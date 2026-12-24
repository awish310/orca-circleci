import type { Job, JobStatus, Pipeline, Workflow, WorkflowStatus } from './circleci.ts'

export type Presentation = 'passed' | 'failed' | 'running' | 'held' | 'waiting'
export type Overall = 'passed' | 'failed' | 'running' | 'held'

export type JobView = {
  id: string
  name: string
  status: JobStatus
  type: 'approval' | 'build'
  jobNumber: number | null
  durationMs: number | null
  presentation: Presentation
}

export type WorkflowView = {
  id: string
  name: string
  status: WorkflowStatus
  collapsedByDefault: boolean
  jobs: JobView[]
  heldJobs: JobView[]
}

export type BranchView = {
  pipelineNumber: number
  workflows: WorkflowView[]
  overall: Overall
}

/** Workflows that only gate other workflows; they pass almost always and are noise. */
const NOISE_WORKFLOWS = new Set(['setup'])

function presentationOf(status: JobStatus): Presentation {
  switch (status) {
    case 'success':
      return 'passed'
    case 'failed':
    case 'infrastructure_fail':
    case 'timedout':
      return 'failed'
    case 'on_hold':
      return 'held'
    // `blocked` means an upstream approval has not been given — the job is fine, it is queued
    // behind a decision. Presenting it as a failure is the single most misleading thing this
    // panel could do.
    case 'blocked':
    case 'not_run':
    case 'not_running':
    case 'queued':
      return 'waiting'
    case 'running':
      return 'running'
    default:
      return 'waiting'
  }
}

const FAILED_WORKFLOW_STATUSES = new Set<WorkflowStatus>(['failed', 'error', 'failing'])

/** The one predicate for "this workflow reads as failed" — shared by `overallOf` and the chip's
 *  `countsOf`, so the dashboard and the status bar never disagree about the same workflow. */
export function isFailedWorkflow(status: WorkflowStatus): boolean {
  return FAILED_WORKFLOW_STATUSES.has(status)
}

export function overallOf(workflows: Workflow[]): Overall {
  if (workflows.some((w) => isFailedWorkflow(w.status))) return 'failed'
  const statuses = new Set(workflows.map((w) => w.status))
  // Running outranks held: CircleCI calls a whole workflow `on_hold` the moment a gate is reached,
  // even while sibling jobs run on. Approvals are found by `hasHold`, not by this badge.
  if (statuses.has('running')) return 'running'
  if (statuses.has('on_hold')) return 'held'
  return 'passed'
}

function toJobView(job: Job): JobView {
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    type: job.type,
    jobNumber: job.jobNumber,
    durationMs:
      job.startedAt !== null && job.stoppedAt !== null ? job.stoppedAt - job.startedAt : null,
    presentation: presentationOf(job.status)
  }
}

export function buildBranchView(
  pipeline: Pipeline,
  workflows: Workflow[],
  jobsByWorkflow: Record<string, Job[]>
): BranchView {
  return {
    pipelineNumber: pipeline.number,
    overall: overallOf(workflows),
    workflows: workflows.map((workflow) => {
      const jobs = (jobsByWorkflow[workflow.id] ?? []).map(toJobView)
      return {
        id: workflow.id,
        name: workflow.name,
        status: workflow.status,
        collapsedByDefault: NOISE_WORKFLOWS.has(workflow.name),
        jobs,
        heldJobs: jobs.filter((j) => j.type === 'approval' && j.presentation === 'held')
      }
    })
  }
}
