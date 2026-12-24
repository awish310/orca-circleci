import { assert, test } from 'orca/testing'
import type { BranchView } from '../model.ts'
import type { PipelineRow } from '../protocol.ts'
import type { Dispatch, VNode } from './view.ts'
import { EXPAND_ALL_LIMIT, expandAllTargets, render, rowsFor } from './view.ts'

function find(node: VNode | string, match: (n: VNode) => boolean): VNode | null {
  if (typeof node === 'string') return null
  if (match(node)) return node
  for (const child of node.children) {
    const found = find(child, match)
    if (found) return found
  }
  return null
}

function byAttr(root: VNode, key: string, value: unknown): VNode | null {
  return find(root, (n) => n.attrs[key] === value)
}

function byTag(root: VNode, tag: string): VNode | null {
  return find(root, (n) => n.tag === tag)
}

function textOf(node: VNode | string): string {
  if (typeof node === 'string') return node
  return node.children.map(textOf).join('')
}

function click(node: VNode | null): void {
  if (node === null) throw new Error('clicked a node that was not found')
  const handler = node.attrs.onClick
  if (typeof handler !== 'function') throw new Error('node has no onClick handler')
  handler()
}

const noopDispatch: Dispatch = {
  setFilter: () => {},
  setRepo: () => {},
  toggle: () => {},
  arm: () => {},
  approve: () => {},
  rerun: () => {},
  cancel: () => {},
  why: () => {},
  openExternal: () => {},
  expandAll: () => {},
  collapseAll: () => {},
  refresh: () => {}
}

function row(pipelineId: string, repo: string, status: PipelineRow['status']): PipelineRow {
  return {
    pipelineId,
    number: 1,
    slug: `gh/acme/${repo}`,
    repo,
    branch: 'master',
    createdAt: 0,
    triggeredBy: 'awish310',
    status,
    hasHold: status === 'held'
  }
}

const rowId = 'pipeline-passed'
const workflowId = 'wf-failed'
const runningWorkflowId = 'wf-running'

const branchViewFixture: BranchView = {
  pipelineNumber: 777,
  overall: 'held',
  workflows: [
    {
      id: 'wf-approval',
      name: 'web',
      status: 'on_hold',
      collapsedByDefault: false,
      jobs: [
        {
          id: 'approval-alpha',
          name: 'approval-alpha',
          status: 'on_hold',
          type: 'approval',
          jobNumber: null,
          durationMs: null,
          presentation: 'held'
        }
      ],
      heldJobs: [
        {
          id: 'approval-alpha',
          name: 'approval-alpha',
          status: 'on_hold',
          type: 'approval',
          jobNumber: null,
          durationMs: null,
          presentation: 'held'
        }
      ]
    },
    {
      id: workflowId,
      name: 'tests',
      status: 'failed',
      collapsedByDefault: false,
      jobs: [
        {
          id: 'job-e2e',
          name: 'e2e-tests',
          status: 'failed',
          type: 'build',
          jobNumber: 101,
          durationMs: 1000,
          presentation: 'failed'
        }
      ],
      heldJobs: []
    },
    {
      id: runningWorkflowId,
      name: 'deploy',
      status: 'running',
      collapsedByDefault: false,
      jobs: [
        {
          id: 'job-deploy',
          name: 'deploy',
          status: 'running',
          type: 'build',
          jobNumber: 102,
          durationMs: null,
          presentation: 'running'
        }
      ],
      heldJobs: []
    }
  ]
}

const base = {
  rows: [
    row(rowId, 'web-app', 'passed'),
    row('pipeline-failed', 'web-app', 'failed'),
    row('pipeline-held', 'web-app', 'held'),
    row('pipeline-running', 'web-app', 'running'),
    row('pipeline-running-other', 'other-app', 'running'),
    row('pipeline-unresolved', 'web-app', 'unresolved')
  ],
  repos: ['web-app', 'other-app'],
  filter: 'all' as const,
  repo: null,
  expanded: {},
  failures: {},
  armed: null,
  busy: {},
  nextCursor: null,
  loadingMore: false,
  autoFillExhausted: false,
  refreshing: false
}

test('the failure filter keeps only failed rows', () => {
  const state = { ...base, filter: 'failure' as const }
  assert.deepEqual(rowsFor(state).map((r) => r.status), ['failed'])
})

test('the approval filter keeps only held rows', () => {
  assert.deepEqual(rowsFor({ ...base, filter: 'approval' }).map((r) => r.status), ['held'])
})

test('the repo filter and a state filter compose', () => {
  const picked = rowsFor({ ...base, filter: 'running', repo: 'web-app' })
  assert.ok(picked.every((r) => r.repo === 'web-app' && r.status === 'running'))
  assert.equal(picked.length, 1)
})

test('an unresolved row renders a dash, never a passing label', () => {
  const el = render({ ...base, rows: [{ ...base.rows[0], status: 'unresolved' }] }, noopDispatch)
  assert.match(textOf(el), /—/)
  assert.doesNotMatch(textOf(el), /Passed/)
})

test('expanding a row renders its workflows and job names', () => {
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  assert.match(textOf(el), /approval-alpha/)
})

test('a held approval job renders an Approve control', () => {
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  assert.ok(byAttr(el, 'data-approve', 'approval-alpha'))
})

test('approving asks for confirmation before dispatching', () => {
  const armCalls: (string | null)[] = []
  const approveCalls: unknown[][] = []
  const expanded = { [rowId]: branchViewFixture }

  const first = render(
    { ...base, expanded },
    { ...noopDispatch, arm: (id) => armCalls.push(id), approve: (...a) => void approveCalls.push(a) }
  )
  click(byAttr(first, 'data-approve', 'approval-alpha'))
  assert.deepEqual(armCalls, ['approval-alpha'])
  assert.equal(approveCalls.length, 0)

  // Task 5 re-renders on every state change; a press of Approve only dispatches `arm`, so the
  // row Confirm must work off `state.armed` from the NEXT render, not a closure from this one.
  const second = render(
    { ...base, expanded, armed: 'approval-alpha' },
    { ...noopDispatch, approve: (...a) => void approveCalls.push(a) }
  )
  click(byAttr(second, 'data-confirm', 'approval-alpha'))
  assert.equal(approveCalls.length, 1)
})

test('rerun and cancel dispatch straight through, no confirm', () => {
  const seen: unknown[][] = []
  const el = render(
    { ...base, expanded: { [rowId]: branchViewFixture } },
    {
      ...noopDispatch,
      rerun: (id, fromFailed) => void seen.push(['rerun', id, fromFailed]),
      cancel: (id) => void seen.push(['cancel', id])
    }
  )
  click(find(el, (n) => 'data-rerun-failed' in n.attrs))
  click(find(el, (n) => 'data-cancel' in n.attrs))
  assert.deepEqual(seen, [
    ['rerun', workflowId, true],
    ['cancel', runningWorkflowId]
  ])
})

test('an error renders in place of the table', () => {
  const el = render({ ...base, error: { kind: 'auth', message: 'x' } }, noopDispatch)
  assert.match(textOf(el), /rejected the token/i)
  assert.equal(byTag(el, 'table'), null)
})

test('an action error renders above the table, which stays visible', () => {
  const el = render({ ...base, actionError: { kind: 'unknown', message: 'cancel failed' } }, noopDispatch)
  assert.match(textOf(el), /cancel failed/)
  assert.ok(byTag(el, 'table'), 'the table must stay visible when only an action failed')
})

test('each status cell carries its own state as data-status, not one flat grey', () => {
  const el = render(base, noopDispatch)
  const passed = byAttr(el, 'data-row', rowId)
  const failed = byAttr(el, 'data-row', 'pipeline-failed')
  const passedStatus = passed?.children.find(
    (c): c is VNode => typeof c !== 'string' && c.attrs.class === 'cci-cell-status'
  )
  const failedStatus = failed?.children.find(
    (c): c is VNode => typeof c !== 'string' && c.attrs.class === 'cci-cell-status'
  )
  assert.equal(passedStatus?.attrs['data-status'], 'passed')
  assert.equal(failedStatus?.attrs['data-status'], 'failed')
  assert.notEqual(passedStatus?.attrs['data-status'], failedStatus?.attrs['data-status'])
})

test('a job status span carries its presentation as data-status too', () => {
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  const held = byAttr(el, 'data-status', 'held')
  const failed = byAttr(el, 'data-status', 'failed')
  assert.ok(held, 'expected a held job status span')
  assert.ok(failed, 'expected a failed job status span')
})

test('a failed job with no job_number offers neither Open nor Why — nothing to link to', () => {
  const noNumber: BranchView = {
    ...branchViewFixture,
    workflows: [
      {
        id: 'wf-infra',
        name: 'infra',
        status: 'failed',
        collapsedByDefault: false,
        jobs: [
          {
            id: 'job-infra-fail',
            name: 'provision',
            status: 'infrastructure_fail',
            type: 'build',
            jobNumber: null,
            durationMs: null,
            presentation: 'failed'
          }
        ],
        heldJobs: []
      }
    ]
  }
  const el = render({ ...base, expanded: { [rowId]: noNumber } }, noopDispatch)
  assert.equal(byAttr(el, 'data-open', 'job-infra-fail'), null)
  assert.equal(byAttr(el, 'data-why', 'job-infra-fail'), null)
  assert.doesNotMatch(textOf(el), /\/jobs\/null/)
})

test('a waiting job with no job_number offers no Open button either — nothing to link to', () => {
  const blocked: BranchView = {
    ...branchViewFixture,
    workflows: [
      {
        id: 'wf-gated',
        name: 'deploy',
        status: 'running',
        collapsedByDefault: false,
        jobs: [
          {
            id: 'job-blocked',
            name: 'deploy-prod',
            status: 'blocked',
            type: 'build',
            jobNumber: null,
            durationMs: null,
            presentation: 'waiting'
          }
        ],
        heldJobs: []
      }
    ]
  }
  const el = render({ ...base, expanded: { [rowId]: blocked } }, noopDispatch)
  assert.equal(byAttr(el, 'data-open', 'job-blocked'), null)
  assert.doesNotMatch(textOf(el), /\/jobs\/null/)
})

test('a checked line shows how long ago the dashboard last fetched', () => {
  const now = Date.now()
  const el = render({ ...base, checkedAt: now - 65_000 }, noopDispatch, now)
  assert.match(textOf(el), /checked 1m ago/)
})

test('no checked line before the first fetch completes', () => {
  const el = render(base, noopDispatch)
  assert.doesNotMatch(textOf(el), /checked/i)
})

test('a pipeline row renders a human start time, not a raw ISO string', () => {
  const now = Date.now()
  const el = render(
    { ...base, rows: [{ ...base.rows[0], createdAt: now - 120_000 }] },
    noopDispatch,
    now
  )
  assert.match(textOf(el), /2m ago/)
  assert.doesNotMatch(textOf(el), /\d{4}-\d{2}-\d{2}T/)
})

test('the trigger column shows who started the pipeline', () => {
  const el = render(base, noopDispatch)
  assert.match(textOf(el), /awish310/)
})

test('any cell but the branch toggles the row, so the whole row is a hit target', () => {
  for (const cell of ['cci-cell-status', 'cci-cell-repo', 'cci-cell-trigger', 'cci-cell-created']) {
    const toggled: string[] = []
    const el = render(base, { ...noopDispatch, toggle: (r) => toggled.push(r.pipelineId) })
    const row = byAttr(el, 'data-row', rowId)!
    click(row.children.find((c): c is VNode => typeof c !== 'string' && c.attrs.class === cell) ?? null)
    assert.deepEqual(toggled, [rowId], `${cell} must toggle its row`)
  }
})

test('the branch cell itself holds no handler — its button bubbles, and toggling twice is a no-op', () => {
  const el = render(base, noopDispatch)
  const row = byAttr(el, 'data-row', rowId)!
  const branchCell = row.children.find(
    (c): c is VNode => typeof c !== 'string' && c.attrs.class === 'cci-cell-branch'
  )
  assert.ok(branchCell, 'expected a branch cell')
  assert.equal(branchCell?.attrs.onClick, undefined)
  assert.equal(typeof byAttr(el, 'data-toggle', rowId)?.attrs.onClick, 'function')
})

test('a row carries whether it is open, so the chevron can point the right way', () => {
  const shut = byAttr(render(base, noopDispatch), 'data-row', rowId)
  const open = byAttr(render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch), 'data-row', rowId)
  assert.equal(shut?.attrs['data-row-open'], 'false')
  assert.equal(open?.attrs['data-row-open'], 'true')
})

test('the approval filter follows hasHold, not the badge — a hold still running must stay findable', () => {
  const heldAndRunning: PipelineRow = { ...row('pipeline-both', 'web-app', 'running'), hasHold: true }
  const rows = rowsFor({ ...base, rows: [...base.rows, heldAndRunning], filter: 'approval' })
  assert.deepEqual(rows.map((r) => r.pipelineId).sort(), ['pipeline-both', 'pipeline-held'])
})

test('Collapse all stays hidden until a row is actually open', () => {
  assert.equal(byAttr(render(base, noopDispatch), 'data-collapse-all', true), null)
  const open = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  assert.ok(byAttr(open, 'data-collapse-all', true), 'an open row must offer a way to shut them all')
})

test('Collapse all dispatches, and vanishes once the last row is shut', () => {
  let collapsed = 0
  const el = render(
    { ...base, expanded: { [rowId]: branchViewFixture } },
    { ...noopDispatch, collapseAll: () => void collapsed++ }
  )
  click(byAttr(el, 'data-collapse-all', true))
  assert.equal(collapsed, 1)
})

test('Expand all dispatches, and vanishes when every visible row is already open', () => {
  let expanded = 0
  const el = render(base, { ...noopDispatch, expandAll: () => void expanded++ })
  click(byAttr(el, 'data-expand-all', true))
  assert.equal(expanded, 1)

  const allOpen = Object.fromEntries(base.rows.map((r) => [r.pipelineId, branchViewFixture]))
  assert.equal(byAttr(render({ ...base, expanded: allOpen }, noopDispatch), 'data-expand-all', true), null)
})

test('Refresh is always on offer — unlike the bulk controls, it never depends on the rows', () => {
  let refreshed = 0
  const el = render(base, { ...noopDispatch, refresh: () => void refreshed++ })
  click(byAttr(el, 'data-refresh', true))
  assert.equal(refreshed, 1)
  const empty = render({ ...base, rows: [], expanded: {} }, noopDispatch)
  assert.ok(byAttr(empty, 'data-refresh', true), 'an empty table is exactly when rechecking is wanted')
})

test('Refresh goes dead while its own request is in flight', () => {
  const el = render({ ...base, refreshing: true }, noopDispatch)
  assert.equal(byAttr(el, 'data-refresh', true)?.attrs.disabled, true)
})

test('Expand all targets only the shut rows the filter is showing', () => {
  const state = { ...base, filter: 'running' as const, expanded: { 'pipeline-running': branchViewFixture } }
  assert.deepEqual(expandAllTargets(state).map((r) => r.pipelineId), ['pipeline-running-other'])
})

test('Expand all stops at the limit — every open row is refetched on every poll', () => {
  const many = Array.from({ length: EXPAND_ALL_LIMIT + 5 }, (_, i) => row(`p${i}`, 'web-app', 'passed'))
  const targets = expandAllTargets({ ...base, rows: many })
  assert.equal(targets.length, EXPAND_ALL_LIMIT)

  // Rows already open spend the same budget, so the second press must not blow past the cap.
  const half = Object.fromEntries(many.slice(0, 10).map((r) => [r.pipelineId, branchViewFixture]))
  assert.equal(expandAllTargets({ ...base, rows: many, expanded: half }).length, EXPAND_ALL_LIMIT - 10)
})

test('the toolbar is findable, so main.ts can measure what the header must clear', () => {
  assert.ok(byAttr(render(base, noopDispatch), 'data-toolbar', true))
})

test('paging has no control of its own — scrolling is the whole interface', () => {
  const more = render({ ...base, nextCursor: 'page-2' }, noopDispatch)
  assert.equal(byAttr(more, 'data-load-more', true), null)
  assert.equal(find(more, (n) => n.tag === 'button' && /load more/i.test(textOf(n))), null)
})

test('a page in flight says so, so the wait is not mistaken for the end', () => {
  const el = render({ ...base, nextCursor: 'page-2', loadingMore: true }, noopDispatch)
  assert.match(textOf(byAttr(el, 'data-more-status', true)!), /loading/i)
})

test('nothing is said while idle — the next page is the scroll away it looks like', () => {
  assert.equal(byAttr(render({ ...base, nextCursor: 'page-2' }, noopDispatch), 'data-more-status', true), null)
})

test('a filter too narrow to fill the page says so rather than looking stuck', () => {
  const el = render(
    { ...base, filter: 'approval', nextCursor: 'page-2', autoFillExhausted: true },
    noopDispatch
  )
  const status = byAttr(el, 'data-more-status', true)
  assert.ok(status, 'a page that cannot scroll and will not grow must explain itself')
  assert.match(textOf(status!), /no more matches/i)
})

test('the running filter includes a pipeline that is both held and running', () => {
  const heldAndRunning: PipelineRow = { ...row('pipeline-both', 'web-app', 'running'), hasHold: true }
  const rows = rowsFor({ ...base, rows: [...base.rows, heldAndRunning], filter: 'running', repo: 'web-app' })
  assert.ok(rows.some((r) => r.pipelineId === 'pipeline-both'))
})
