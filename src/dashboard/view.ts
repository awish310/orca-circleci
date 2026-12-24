import type { BranchView, JobView, Presentation, WorkflowView } from '../model.ts'
import type { CircleCIErrorView, PipelineRow } from '../protocol.ts'

export type VNode = { tag: string; attrs: Record<string, unknown>; children: (VNode | string)[] }

export type Filter = 'all' | 'mine' | 'failure' | 'approval' | 'running'

export type DashboardState = {
  rows: PipelineRow[]
  repos: string[]
  filter: Filter
  repo: string | null
  expanded: Record<string, BranchView>
  failures: Record<string, { classname: string; name: string; message: string }[]>
  /** The job id awaiting a confirm, or null. Lives in state, not a render closure, because
   *  Task 5 re-renders on every poll tick and a closure-local flag would not survive that. */
  armed: string | null
  /** Job or workflow ids with a request in flight; keeps a double-click from re-POSTing. */
  busy: Record<string, boolean>
  /** CircleCI's token for the page after the last one loaded, or null at the end of the list. */
  nextCursor: string | null
  loadingMore: boolean
  /** Set when the page still does not fill the viewport after spending the self-fill budget:
   *  there is more to fetch, but no scroll gesture will ever arrive to ask for it. */
  autoFillExhausted: boolean
  /** A recheck asked for by hand is in flight. Separate from `loadingMore`: that one grows the
   *  list downward, this one refetches what is already on screen. */
  refreshing: boolean
  /** Blocks the whole table: nothing to show instead (the list itself failed to load). */
  error?: CircleCIErrorView
  /** One action (toggle/approve/rerun/cancel/why) failed; the table's existing rows are still
   *  good, so this renders above them rather than replacing them. */
  actionError?: CircleCIErrorView
  checkedAt?: number
}

export type Dispatch = {
  setFilter(f: Filter): void
  setRepo(r: string | null): void
  toggle(row: PipelineRow): void
  arm(jobId: string | null): void
  approve(workflowId: string, jobId: string, jobName: string): void
  rerun(workflowId: string, fromFailed: boolean): void
  cancel(workflowId: string): void
  why(slug: string, jobNumber: number, jobId: string): void
  openExternal(url: string): void
  expandAll(): void
  collapseAll(): void
  refresh(): void
}

function h(tag: string, attrs: Record<string, unknown> = {}, children: (VNode | string)[] = []): VNode {
  return { tag, attrs, children }
}

const MATCHES: Partial<Record<Filter, (r: PipelineRow) => boolean>> = {
  failure: (r) => r.status === 'failed',
  // Not `status === 'held'`: a hold whose siblings are still running shows a Running badge.
  approval: (r) => r.hasHold,
  running: (r) => r.status === 'running'
}

export function rowsFor(state: DashboardState): PipelineRow[] {
  const scoped = state.repo === null ? state.rows : state.rows.filter((r) => r.repo === state.repo)
  const matches = MATCHES[state.filter]
  return matches === undefined ? scoped : scoped.filter(matches)
}

/** Opening a row costs a `cci.pipeline` round trip, and `refreshExpanded` refetches every open
 *  row on every poll tick — so bulk expand opens a head rather than putting a whole page on that
 *  loop and spending the token's rate limit on rows nobody is reading. */
export const EXPAND_ALL_LIMIT = 15

/** The rows Expand all would actually open: visible, shut, and within what is left of the budget
 *  that the already-open rows are spending. */
export function expandAllTargets(state: DashboardState): PipelineRow[] {
  const room = EXPAND_ALL_LIMIT - Object.keys(state.expanded).length
  if (room <= 0) return []
  return rowsFor(state)
    .filter((r) => !state.expanded[r.pipelineId])
    .slice(0, room)
}

const STATUS_LABEL: Record<PipelineRow['status'], string> = {
  passed: 'Passed',
  failed: 'Failed',
  held: 'Held',
  running: 'Running',
  unresolved: '—'
}

const JOB_LABEL: Record<Presentation, string> = {
  passed: 'Passed',
  failed: 'Failed',
  held: 'Held',
  running: 'Running',
  waiting: 'Waiting'
}

const FILTERS: { value: Filter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'failure', label: 'Failures' },
  { value: 'approval', label: 'Approvals' },
  { value: 'running', label: 'Running' }
]

function errorMessage(error: CircleCIErrorView): string {
  switch (error.kind) {
    case 'auth':
      return 'CircleCI rejected the token. Check it is a personal API token and has not been revoked.'
    case 'notFound':
      return 'CircleCI has no project for this repository. It may not be set up there yet.'
    case 'rateLimited':
      return 'CircleCI is rate limiting this token. Checks will resume shortly.'
    case 'unreachable':
      // Already a complete sentence; the worker, not CircleCI, is what did not answer.
      return error.message
    case 'notConfigured':
      // Nothing failed — the plugin has not been told where to look yet.
      return error.message
    default:
      return `Could not reach CircleCI: ${error.message}`
  }
}

function jobUrl(row: PipelineRow, pipelineNumber: number, workflow: WorkflowView, job: JobView): string {
  const base = `https://app.circleci.com/pipelines/${row.slug}/${pipelineNumber}/workflows/${workflow.id}`
  // A held approval has a job_number but no job page to land on; its workflow is where you act.
  return job.type === 'approval' ? base : `${base}/jobs/${job.jobNumber}`
}

/** The toolbar's right-hand group: controls that act on the table rather than on what it holds. */
function renderActions(state: DashboardState, dispatch: Dispatch): VNode {
  const open = Object.keys(state.expanded).length
  const shut = rowsFor(state).filter((r) => !state.expanded[r.pipelineId]).length
  const targets = expandAllTargets(state)
  const buttons: VNode[] = []
  if (targets.length > 0) {
    const capped = targets.length < shut
    buttons.push(
      h(
        'button',
        {
          class: 'cci-bulk-expand',
          'data-expand-all': true,
          title: capped
            ? `Opens ${targets.length} of the ${shut} shut rows. Open rows are refetched on every poll, so this stops at ${EXPAND_ALL_LIMIT}.`
            : 'Open every pipeline in the list at once',
          onClick: () => dispatch.expandAll()
        },
        [capped ? `Expand ${targets.length}` : 'Expand all']
      )
    )
  }
  if (open > 0) {
    buttons.push(
      h(
        'button',
        {
          class: 'cci-bulk-collapse',
          'data-collapse-all': true,
          // A filter can hide an open row, so the count is not always what is on screen.
          title: `Shut all ${open} open ${open === 1 ? 'pipeline' : 'pipelines'}`,
          onClick: () => dispatch.collapseAll()
        },
        ['Collapse all']
      )
    )
  }
  // Unconditional, unlike the two above: the poll is on a five-minute cadence, so this is the
  // only way to see a run that started a minute ago — and an empty table is when that matters most.
  buttons.push(
    h(
      'button',
      {
        class: 'cci-refresh',
        'data-refresh': true,
        title: state.refreshing ? 'Rechecking…' : 'Check CircleCI again now',
        ...(state.refreshing ? { disabled: true } : {}),
        onClick: () => dispatch.refresh()
      },
      ['Refresh']
    )
  )
  return h('div', { class: 'cci-actions' }, buttons)
}

function renderToolbar(state: DashboardState, dispatch: Dispatch): VNode {
  return h('div', { class: 'cci-toolbar', 'data-toolbar': true }, [
    h(
      'div',
      { class: 'cci-filters', role: 'tablist' },
      FILTERS.map((f) =>
        h(
          'button',
          {
            class: 'cci-filter',
            'data-filter': f.value,
            'aria-pressed': state.filter === f.value,
            onClick: () => dispatch.setFilter(f.value)
          },
          [f.label]
        )
      )
    ),
    h(
      'select',
      {
        'data-repo-select': true,
        value: state.repo ?? 'all',
        onChange: (value: string) => dispatch.setRepo(value === 'all' ? null : value)
      },
      [
        h('option', { value: 'all' }, ['All repos']),
        ...state.repos.map((r) => h('option', { value: r }, [r]))
      ]
    ),
    renderActions(state, dispatch)
  ])
}

function renderFailures(tests: DashboardState['failures'][string]): VNode {
  return h(
    'div',
    { class: 'cci-failures' },
    tests.map((t) =>
      h('div', { class: 'cci-failure' }, [
        h('div', { class: 'cci-failure-classname' }, [t.classname]),
        h('div', { class: 'cci-failure-name' }, [t.name]),
        ...(t.message === '' ? [] : [h('div', { class: 'cci-failure-message' }, [t.message])])
      ])
    )
  )
}

function renderApproval(state: DashboardState, workflow: WorkflowView, job: JobView, dispatch: Dispatch): VNode {
  if (state.armed !== job.id) {
    return h('span', { class: 'cci-approval' }, [
      h(
        'button',
        {
          class: 'cci-approve',
          'data-approve': job.id,
          title: `Release the ${job.name} hold so the workflow continues. Asks you to confirm first.`,
          onClick: () => dispatch.arm(job.id)
        },
        ['Approve']
      )
    ])
  }
  const busy = Boolean(state.busy[job.id])
  return h('span', { class: 'cci-approval' }, [
    h(
      'button',
      {
        class: 'cci-confirm',
        'data-confirm': job.id,
        title: `Approve ${job.name} now. This cannot be undone.`,
        ...(busy ? { disabled: true } : {}),
        onClick: () => dispatch.approve(workflow.id, job.id, job.name)
      },
      ['Yes, approve']
    ),
    h(
      'button',
      {
        class: 'cci-cancel-approve',
        'data-cancel-approve': job.id,
        title: 'Leave the hold alone',
        ...(busy ? { disabled: true } : {}),
        onClick: () => dispatch.arm(null)
      },
      ['Back']
    )
  ])
}

function renderWhy(
  state: DashboardState,
  row: PipelineRow,
  job: JobView,
  jobNumber: number,
  dispatch: Dispatch
): VNode[] {
  const nodes: VNode[] = [
    h(
      'button',
      {
        class: 'cci-why',
        'data-why': job.id,
        title: 'List the tests that failed in this job',
        onClick: () => dispatch.why(row.slug, jobNumber, job.id)
      },
      ['Why it failed']
    )
  ]
  const loaded = state.failures[job.id]
  if (loaded) nodes.push(renderFailures(loaded))
  return nodes
}

function renderJob(
  state: DashboardState,
  row: PipelineRow,
  pipelineNumber: number,
  workflow: WorkflowView,
  job: JobView,
  dispatch: Dispatch
): VNode {
  const isHeld = job.type === 'approval' && job.presentation === 'held'
  const children: VNode[] = [
    h('span', { class: 'cci-job-status', 'data-status': job.presentation }, [JOB_LABEL[job.presentation]]),
    h('span', { class: 'cci-job-name' }, [job.name])
  ]
  if (isHeld) {
    children.push(renderApproval(state, workflow, job, dispatch))
  } else if (job.presentation === 'failed' && job.jobNumber !== null) {
    children.push(...renderWhy(state, row, job, job.jobNumber, dispatch))
  } else if (job.jobNumber !== null) {
    // A job with no job_number yet (waiting, or an infra fail before a job page existed) has
    // nothing to open — same guard as the sidebar's loadFailures (panel.tsx:103).
    children.push(
      h(
        'button',
        {
          class: 'cci-job-open',
          'data-open': job.id,
          title: 'Open this job on circleci.com in your browser',
          onClick: () => dispatch.openExternal(jobUrl(row, pipelineNumber, workflow, job))
        },
        ['Open in CircleCI']
      )
    )
  }
  return h('div', { class: 'cci-job', 'data-job': job.id }, children)
}

function renderWorkflowActions(state: DashboardState, workflow: WorkflowView, dispatch: Dispatch): VNode {
  const busy = Boolean(state.busy[workflow.id])
  const disabled = busy ? { disabled: true } : {}
  const children: VNode[] = [
    h(
      'button',
      {
        class: 'cci-rerun',
        'data-rerun': workflow.id,
        title: 'Run every job in this workflow again from the start',
        ...disabled,
        onClick: () => dispatch.rerun(workflow.id, false)
      },
      ['Rerun all jobs']
    )
  ]
  if (workflow.status === 'failed') {
    children.push(
      h(
        'button',
        {
          class: 'cci-rerun-failed',
          'data-rerun-failed': workflow.id,
          title: 'Run only the jobs that failed, reusing what already passed',
          ...disabled,
          onClick: () => dispatch.rerun(workflow.id, true)
        },
        ['Rerun failed only']
      )
    )
  }
  if (workflow.status === 'running') {
    children.push(
      h(
        'button',
        {
          class: 'cci-cancel',
          'data-cancel': workflow.id,
          title: 'Stop this workflow now, leaving its jobs unfinished',
          ...disabled,
          onClick: () => dispatch.cancel(workflow.id)
        },
        ['Stop this run']
      )
    )
  }
  return h('div', { class: 'cci-workflow-actions' }, children)
}

function renderWorkflow(
  state: DashboardState,
  row: PipelineRow,
  branch: BranchView,
  workflow: WorkflowView,
  dispatch: Dispatch
): VNode {
  return h('div', { class: 'cci-workflow', 'data-workflow': workflow.id }, [
    h('div', { class: 'cci-workflow-header' }, [`${workflow.name} — ${workflow.status}`]),
    h(
      'div',
      { class: 'cci-jobs' },
      workflow.jobs.map((job) => renderJob(state, row, branch.pipelineNumber, workflow, job, dispatch))
    ),
    renderWorkflowActions(state, workflow, dispatch)
  ])
}

/** No sidebar `RelativeTime` component here — the editor frame is plain DOM. */
export function relativeTime(at: number, now: number): string {
  const diffSec = Math.max(0, Math.round((now - at) / 1000))
  if (diffSec < 5) return 'just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const minutes = Math.round(diffSec / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.round(hours / 24)}d ago`
}

function renderRow(state: DashboardState, row: PipelineRow, dispatch: Dispatch, now: number): VNode[] {
  const branch = state.expanded[row.pipelineId]
  // Every cell but the branch toggles the row. Attaching this to the <tr> instead would double-fire
  // on the branch button, which bubbles — and toggling twice is a silent no-op.
  const toggleCell = { onClick: () => dispatch.toggle(row) }
  const main = h(
    'tr',
    {
      class: 'cci-row',
      'data-row': row.pipelineId,
      'data-status': row.status,
      'data-row-open': branch ? 'true' : 'false'
    },
    [
      h('td', { class: 'cci-cell-status', 'data-status': row.status, ...toggleCell }, [
        h('span', { class: 'cci-status-pill' }, [STATUS_LABEL[row.status]])
      ]),
      h('td', { class: 'cci-cell-repo', ...toggleCell }, [row.repo]),
      h('td', { class: 'cci-cell-branch' }, [
        h(
          'button',
          {
            class: 'cci-toggle',
            'data-toggle': row.pipelineId,
            title: 'Show this pipeline’s workflows and jobs',
            onClick: () => dispatch.toggle(row)
          },
          [`${row.branch} #${row.number}`]
        )
      ]),
      h('td', { class: 'cci-cell-trigger', ...toggleCell }, [row.triggeredBy || '—']),
      h('td', { class: 'cci-cell-created', ...toggleCell }, [relativeTime(row.createdAt, now)])
    ]
  )
  if (!branch) return [main]
  const detail = h('tr', { class: 'cci-detail', 'data-expanded': row.pipelineId }, [
    h(
      'td',
      { class: 'cci-detail-cell', colspan: 5 },
      branch.workflows.map((wf) => renderWorkflow(state, row, branch, wf, dispatch))
    )
  ])
  return [main, detail]
}

function renderTable(state: DashboardState, dispatch: Dispatch, now: number): VNode {
  return h('table', { class: 'cci-table' }, [
    h('thead', {}, [
      h('tr', {}, [
        h('th', {}, ['Status']),
        h('th', {}, ['Repo']),
        h('th', {}, ['Branch']),
        h('th', {}, ['Trigger']),
        h('th', {}, ['Created'])
      ])
    ]),
    h(
      'tbody',
      {},
      rowsFor(state).flatMap((row) => renderRow(state, row, dispatch, now))
    )
  ])
}

function renderError(error: CircleCIErrorView, variant: 'blocking' | 'action' = 'blocking'): VNode {
  const className = variant === 'action' ? 'cci-error cci-action-error' : 'cci-error'
  return h('div', { class: className, role: 'alert' }, [errorMessage(error)])
}

/** Paging is the scroll — there is nothing to press. This only speaks up when silence would
 *  read as the end of the list: while a page is in flight, and when a filter is too narrow to
 *  fill the viewport, where no scroll gesture can ever arrive to fetch more. */
function renderMore(state: DashboardState): VNode[] {
  if (state.nextCursor === null) return []
  const message = state.loadingMore
    ? 'Loading…'
    : state.autoFillExhausted
      ? `No more matches in the last ${state.rows.length} pipelines.`
      : null
  if (message === null) return []
  return [h('div', { class: 'cci-more', 'data-more-status': true }, [message])]
}

export function render(state: DashboardState, dispatch: Dispatch, now: number = Date.now()): VNode {
  const checked =
    state.checkedAt === undefined
      ? []
      : [h('div', { class: 'cci-checked' }, [`checked ${relativeTime(state.checkedAt, now)}`])]
  return h('div', { class: 'cci-dashboard' }, [
    renderToolbar(state, dispatch),
    ...checked,
    ...(state.actionError ? [renderError(state.actionError, 'action')] : []),
    state.error ? renderError(state.error) : renderTable(state, dispatch, now),
    ...(state.error ? [] : renderMore(state))
  ])
}
