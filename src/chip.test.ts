import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import type { Job, Pipeline, Workflow } from './circleci.ts'
import { buildBranchView, overallOf } from './model.ts'
import { chipFor, countsOf } from './chip.ts'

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

const view = buildBranchView(pipeline, workflows, byWorkflow)

test('counts held approval jobs and failed workflows from a view', () => {
  assert.deepEqual(countsOf(view), { holds: 3, failures: 1 })
})

test('failures counts failed workflows, not failed jobs', () => {
  // tests.json's single failed workflow holds exactly one failed job (e2e-tests); a count that
  // happened to tally failed jobs instead would also read 1 here, so this alone cannot confirm
  // the right unit. See the view assembled below, which adds a second failed job to the same
  // failed workflow: a per-job counter would read 2, a per-workflow counter stays at 1.
  const extraFailedJob: Job = {
    id: 'extra-fail',
    name: 'lint',
    status: 'failed',
    type: 'build',
    jobNumber: 999,
    startedAt: null,
    stoppedAt: null
  }
  const testsWorkflow = workflows.find((w) => w.name === 'tests')
  assert.ok(testsWorkflow, 'fixture must contain a tests workflow')
  const doubled = buildBranchView(pipeline, workflows, {
    ...byWorkflow,
    [testsWorkflow.id]: [...byWorkflow[testsWorkflow.id], extraFailedJob]
  })
  assert.equal(countsOf(doubled).failures, 1)
})

test('nothing waiting reads neutral with no counts', () => {
  assert.deepEqual(chipFor({ holds: 0, failures: 0 }), {
    text: 'CircleCI',
    tone: 'neutral',
    visible: true
  })
})

test('holds alone read warning', () => {
  assert.equal(chipFor({ holds: 3, failures: 0 }).text, 'CircleCI · 3 holds')
  assert.equal(chipFor({ holds: 3, failures: 0 }).tone, 'warning')
})

test('one hold is singular', () => {
  assert.equal(chipFor({ holds: 1, failures: 0 }).text, 'CircleCI · 1 hold')
})

test('failures win the tone and both counts show', () => {
  assert.deepEqual(chipFor({ holds: 3, failures: 1 }), {
    text: 'CircleCI · 3 holds · 1 failed',
    tone: 'danger',
    visible: true
  })
})

test('no token and no project hide the chip entirely', () => {
  assert.equal(chipFor(null).visible, false)
})

test('countsOf treats "error" and "failing" workflows as failures, like overallOf does', () => {
  const errorWorkflow: Workflow = { id: 'e1', name: 'build', status: 'error', createdAt: 0 }
  const failingWorkflow: Workflow = { id: 'f1', name: 'deploy', status: 'failing', createdAt: 0 }
  const erroring = buildBranchView(pipeline, [errorWorkflow], { e1: [] })
  const failing = buildBranchView(pipeline, [failingWorkflow], { f1: [] })

  assert.equal(overallOf([errorWorkflow]), 'failed')
  assert.equal(countsOf(erroring).failures, 1, 'countsOf must agree with overallOf on "error"')

  assert.equal(overallOf([failingWorkflow]), 'failed')
  assert.equal(countsOf(failing).failures, 1, 'countsOf must agree with overallOf on "failing"')
})
