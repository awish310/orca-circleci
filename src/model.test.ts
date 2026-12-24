import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import type { Job, Pipeline, Workflow } from './circleci.ts'
import { buildBranchView } from './model.ts'

const WEB_WF = 'f734e364-5315-43dc-83c3-20a55fa19831'
const TESTS_WF = 'fdce4e5c-3cc2-4d55-9e11-e99973e5c2ae'
const SETUP_WF = '89bdef9d-cc01-4d52-be5c-97eb217e19e5'

const raw = (name: string): { items: Record<string, unknown>[] } =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))

const jobsOf = (workflowId: string): Job[] =>
  raw(`jobs_${workflowId}.json`).items.map((j) => ({
    id: String(j.id),
    name: String(j.name),
    status: j.status as Job['status'],
    type: j.type === 'approval' ? 'approval' : 'build',
    jobNumber: typeof j.job_number === 'number' ? j.job_number : null,
    startedAt: typeof j.started_at === 'string' ? Date.parse(j.started_at) : null,
    stoppedAt: typeof j.stopped_at === 'string' ? Date.parse(j.stopped_at) : null
  }))

const workflows: Workflow[] = raw('wf.json').items.map((w) => ({
  id: String(w.id),
  name: String(w.name),
  status: w.status as Workflow['status'],
  createdAt: Date.parse(String(w.created_at))
}))

const pipeline: Pipeline = {
  id: 'bc99f3ce-fd80-411d-93a6-28afe573b7df',
  number: 13081,
  state: 'created',
  branch: 'master',
  createdAt: 0
}

const byWorkflow: Record<string, Job[]> = {
  [WEB_WF]: jobsOf(WEB_WF),
  [TESTS_WF]: jobsOf(TESTS_WF),
  [SETUP_WF]: jobsOf(SETUP_WF)
}

const view = () => buildBranchView(pipeline, workflows, byWorkflow)
const workflowNamed = (name: string) => view().workflows.find((w) => w.name === name)
const jobNamed = (workflow: string, job: string) =>
  workflowNamed(workflow)?.jobs.find((j) => j.name === job)

test('a blocked job presents as "waiting", not "failed"', () => {
  assert.equal(jobNamed('web', 'deploy-alpha')?.presentation, 'waiting')
})

test('an on_hold approval job presents as "held"', () => {
  assert.equal(jobNamed('web', 'approval-alpha')?.presentation, 'held')
})

test('a failed job presents as "failed"', () => {
  assert.equal(jobNamed('tests', 'e2e-tests')?.presentation, 'failed')
})

test('the setup workflow is collapsed by default', () => {
  assert.equal(workflowNamed('setup')?.collapsedByDefault, true)
  assert.equal(workflowNamed('web')?.collapsedByDefault, false)
  assert.equal(workflowNamed('tests')?.collapsedByDefault, false)
})

test('heldJobs lists only approval jobs awaiting a decision', () => {
  assert.deepEqual(
    workflowNamed('web')?.heldJobs.map((j) => j.name).sort(),
    ['approval-alpha', 'approval-dev2', 'approval-dev3']
  )
})

test('overall is "failed" when any workflow failed, even with another held', () => {
  assert.equal(view().overall, 'failed')
})

test('overall is "held" when a workflow is on hold and none failed', () => {
  const heldOnly = workflows.filter((w) => w.name !== 'tests')
  assert.equal(buildBranchView(pipeline, heldOnly, byWorkflow).overall, 'held')
})

test('overall is "passed" when every workflow succeeded', () => {
  const passing = workflows.filter((w) => w.name === 'setup')
  assert.equal(buildBranchView(pipeline, passing, byWorkflow).overall, 'passed')
})

test('durationMs is null for a job that never started', () => {
  const never: Job = {
    id: 'j1',
    name: 'deploy-prod',
    status: 'blocked',
    type: 'build',
    jobNumber: null,
    startedAt: null,
    stoppedAt: null
  }
  const built = buildBranchView(
    pipeline,
    [{ id: 'w1', name: 'w', status: 'on_hold', createdAt: 0 }],
    { w1: [never] }
  )
  assert.equal(built.workflows[0].jobs[0].durationMs, null)
})

test('durationMs spans started to stopped', () => {
  const ran: Job = {
    id: 'j2',
    name: 'build',
    status: 'success',
    type: 'build',
    jobNumber: 1,
    startedAt: 1000,
    stoppedAt: 4000
  }
  const built = buildBranchView(
    pipeline,
    [{ id: 'w1', name: 'w', status: 'success', createdAt: 0 }],
    { w1: [ran] }
  )
  assert.equal(built.workflows[0].jobs[0].durationMs, 3000)
})

test('pipelineNumber comes from the pipeline', () => {
  assert.equal(view().pipelineNumber, 13081)
})

test('a workflow with no fetched jobs yields an empty job list, not a throw', () => {
  const built = buildBranchView(pipeline, workflows, {})
  assert.deepEqual(built.workflows.map((w) => w.jobs.length), [0, 0, 0])
})

test('overall is "running" when a hold is open but another workflow is still working', () => {
  const stillRunning: Workflow[] = [
    { id: 'w-hold', name: 'deploy_lambda', status: 'on_hold', createdAt: 0 },
    { id: 'w-run', name: 'build', status: 'running', createdAt: 0 }
  ]
  assert.equal(buildBranchView(pipeline, stillRunning, {}).overall, 'running')
})

test('a failure still outranks a run, so the worst news keeps the badge', () => {
  const both: Workflow[] = [
    { id: 'w-run', name: 'build', status: 'running', createdAt: 0 },
    { id: 'w-fail', name: 'tests', status: 'failed', createdAt: 0 }
  ]
  assert.equal(buildBranchView(pipeline, both, {}).overall, 'failed')
})
