import type { BranchView } from './model.ts'

export type CircleCIErrorView = {
  /** `unreachable` is dashboard-local — the worker itself never answered — distinct from
   *  `network`, which is CircleCI's own API failing to respond; conflating the two doubled the
   *  message ("Could not reach CircleCI: Could not reach the CircleCI worker: …"). */
  kind: 'auth' | 'notFound' | 'rateLimited' | 'network' | 'unreachable' | 'notConfigured' | 'unknown'
  message: string
}

export type PipelineRow = {
  pipelineId: string
  number: number
  slug: string
  repo: string
  branch: string
  createdAt: number
  triggeredBy: string
  status: 'passed' | 'failed' | 'running' | 'held' | 'unresolved'
  /** A workflow is on_hold. Separate from `status`, which a run or a failure outranks — the
   *  Approvals filter needs grantable holds whatever badge the row happens to be showing. */
  hasHold: boolean
}

export type SetupState = 'noToken' | 'noWorkspace' | 'noSlug' | 'secretsUnavailable' | 'ready'

export {}

declare module 'orca' {
  interface PluginRequests {
    /** Why the panel cannot show anything yet, or `ready`. */
    'cci.status': { output: { state: SetupState } }
    /** Stores the CircleCI token in Orca's encrypted secrets. */
    'cci.setToken': { input: { token: string }; output: { ok: boolean; error?: string } }
    /** The focused workspace's branch, its latest pipeline, and that pipeline's workflows. */
    'cci.branch': {
      output: {
        repo: string
        branch: string
        view: BranchView | null
        error?: CircleCIErrorView
        checkedAt: number
      }
    }
    /** One org-wide page of pipelines, filtered and status-resolved for the visible head. */
    'cci.pipelines': {
      input: { mine: boolean; repo: string | null; cursor?: string }
      output: {
        rows: PipelineRow[]
        nextCursor: string | null
        repos: string[]
        checkedAt: number
        error?: CircleCIErrorView
      }
    }
    /** One pipeline picked from the list, shaped exactly like cci.branch's view. */
    'cci.pipeline': {
      input: { pipelineId: string; slug: string }
      output: {
        repo: string
        branch: string
        view: BranchView | null
        error?: CircleCIErrorView
      }
    }
    /** Failed test names for one job. Filtered and capped in the worker. */
    'cci.failures': {
      input: { slug: string; jobNumber: number }
      output: { tests: { classname: string; name: string; message: string }[]; truncated: boolean }
    }
    /** Releases a held approval job. */
    'cci.approve': {
      input: { workflowId: string; jobId: string }
      output: { ok: boolean; error?: CircleCIErrorView }
    }
    /** Reruns a workflow, optionally only its failed jobs. */
    'cci.rerun': {
      input: { workflowId: string; fromFailed: boolean }
      output: { ok: boolean; error?: CircleCIErrorView }
    }
    /** Cancels a running workflow. */
    'cci.cancel': {
      input: { workflowId: string }
      output: { ok: boolean; error?: CircleCIErrorView }
    }
  }
  interface PluginPanelEvents {
    /** Posted when the worker has newer data than the panel is showing. */
    'cci.changed': { scope: 'branch' | 'pipelines' }
  }
}
