import type { BranchView } from '../model.ts'
import type { CircleCIErrorView, PipelineRow } from '../protocol.ts'
import '../protocol.ts'
import { toDom } from './dom.ts'
import { STYLE } from './style.ts'
import { expandAllTargets, render, type DashboardState, type Dispatch, type Filter } from './view.ts'

function initialState(): DashboardState {
  return {
    rows: [],
    repos: [],
    filter: 'all',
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
}

/** How many pages the dashboard will fetch unasked while trying to fill the viewport. Without a
 *  ceiling, a filter that matches nothing — Approvals on a quiet day — would walk the whole org
 *  one page at a time, spending 16 requests a page, and never fill anything. */
export const AUTO_FILL_LIMIT = 3

/** How close to the end counts as the end, in px. Generous enough that the next page is already
 *  arriving by the time the last row is read. */
const SCROLL_SLACK = 200

export function atBottom(
  metrics: { scrollTop: number; clientHeight: number; scrollHeight: number },
  slack: number = SCROLL_SLACK
): boolean {
  // A page with no scrollbar has no gesture to read; treating it as "at the bottom" would page
  // the whole org in unprompted whenever a filter narrowed the table to a handful of rows.
  if (metrics.scrollHeight <= metrics.clientHeight) return false
  return metrics.scrollHeight - (metrics.scrollTop + metrics.clientHeight) <= slack
}

/** Later pages are appended, and a poll only ever refetches page one — so refreshed rows must
 *  overwrite their old copies in place while everything paged in below them survives. */
function mergeRows(existing: PipelineRow[], incoming: PipelineRow[]): PipelineRow[] {
  const byId = new Map(existing.map((r) => [r.pipelineId, r]))
  for (const row of incoming) byId.set(row.pipelineId, row)
  return [...byId.values()].sort((a, b) => b.createdAt - a.createdAt)
}

function injectStyle(): void {
  const tag = document.createElement('style')
  tag.textContent = STYLE
  document.head.append(tag)
}

/** `plugin.request` rejects (timeout, `unavailable`, an unhandled name) on top of the in-band
 *  `error` a successful answer can carry; both must end up on screen, not dropped. */
function workerUnreachable(error: unknown): CircleCIErrorView {
  const message = error instanceof Error ? error.message : 'The worker did not answer.'
  return { kind: 'unreachable', message: `Could not reach the CircleCI worker: ${message}` }
}

function withoutKey(map: Record<string, boolean>, key: string): Record<string, boolean> {
  const next = { ...map }
  delete next[key]
  return next
}

/** What `start` needs from the plugin's own worker — narrow enough that a test can hand in its
 *  own, since `orca.plugin` is frozen and `mockEditorHost` answers only document calls. */
export type PluginBridge = { request: typeof orca.plugin.request; on: typeof orca.plugin.on }

export async function start(worker?: PluginBridge): Promise<void> {
  // No-ops before the host installs `orca.document`: at module load under `orca plugin test`,
  // nothing has set it up yet, so the real call below comes from the test body instead.
  if (typeof orca === 'undefined' || !orca.document) return
  const plugin = worker ?? orca.plugin
  // Orca only treats a custom editor as loaded once it asks for its document; this dashboard
  // has no use for the content, but still has to complete that handshake.
  await orca.document.get()

  injectStyle()
  let state = initialState()
  // Pages fetched unasked for the current query; a new query gets a fresh budget.
  let autoPages = 0
  const root = document.createElement('div')
  document.body.append(root)

  /** The column header sticks directly below the toolbar, so it needs the toolbar's real height.
   *  style.ts can only guess it; this reads it back. A no-op under `orca plugin test`, whose DOM
   *  has no layout to measure and whose `document` has no documentElement. */
  function measureToolbar(): void {
    const toolbar = root.querySelector('[data-toolbar]') as { offsetHeight?: number } | null
    const height = toolbar?.offsetHeight ?? 0
    if (height > 0) document.documentElement?.style?.setProperty('--cci-toolbar-h', `${height}px`)
  }

  function renderNow(): void {
    root.replaceChildren(toDom(render(state, dispatch)))
    measureToolbar()
    fillViewport()
  }

  /** Runs one action, always leaving something on screen: a rejected request becomes a banner
   *  rather than a click that silently does nothing. `slot` picks whether that banner blocks the
   *  table (the list itself has nothing to show) or sits above it (the rows are still good). */
  async function guarded(run: () => Promise<void>, slot: 'error' | 'actionError' = 'error'): Promise<void> {
    try {
      await run()
    } catch (error) {
      state = { ...state, [slot]: workerUnreachable(error) }
    }
    renderNow()
  }

  /** Like `guarded`, but for a control keyed by `key` (a job or workflow id): marks it busy before
   *  `run` starts and always clears it after, so a second click while the request is in flight is
   *  a no-op rather than a second POST. Always reports to `actionError` — the table's existing
   *  rows stay valid even when one action on them fails. */
  async function guardedAction(key: string, run: () => Promise<void>): Promise<void> {
    // Cleared up front so a clean run leaves it cleared; a thrown or in-band failure below
    // overwrites it again, same as it always did.
    state = { ...state, actionError: undefined }
    try {
      await run()
    } catch (error) {
      state = { ...state, actionError: workerUnreachable(error) }
    }
    state = { ...state, busy: withoutKey(state.busy, key) }
    renderNow()
  }

  /** `reset` is for a new query — a different repo or `mine` — where the pages already loaded
   *  answered a different question and have to go. `merge` is the poll tick: it refetches page
   *  one for fresh statuses and leaves everything paged in below it alone. */
  function refetchPipelines(mode: 'reset' | 'merge' = 'reset'): Promise<void> {
    return guarded(async () => {
      const result = await plugin.request('cci.pipelines', {
        mine: state.filter === 'mine',
        repo: state.repo
      })
      const merging = mode === 'merge'
      if (!merging) autoPages = 0
      state = {
        ...state,
        autoFillExhausted: merging ? state.autoFillExhausted : false,
        rows: merging ? mergeRows(state.rows, result.rows) : result.rows,
        // Page one's cursor points at page two, which a merge has very likely already loaded.
        nextCursor: merging ? state.nextCursor : result.nextCursor,
        repos: merging ? [...new Set([...state.repos, ...result.repos])].sort() : result.repos,
        error: result.error,
        actionError: undefined,
        checkedAt: result.checkedAt
      }
    })
  }

  /** Keeps any open row's detail current after an action changes its workflows. One row's
   *  rejection must not stop the others, so each gets its own try/catch rather than Promise.all
   *  failing closed. */
  async function refreshExpanded(): Promise<void> {
    await Promise.all(
      Object.keys(state.expanded).map(async (pipelineId) => {
        const row = state.rows.find((r) => r.pipelineId === pipelineId)
        if (!row) return
        try {
          const result = await plugin.request('cci.pipeline', { pipelineId, slug: row.slug })
          if (result.view) state = { ...state, expanded: { ...state.expanded, [pipelineId]: result.view } }
        } catch (error) {
          state = { ...state, actionError: workerUnreachable(error) }
        }
      })
    )
  }

  function loadMore(): void {
    if (state.loadingMore || state.nextCursor === null) return
    const cursor = state.nextCursor
    state = { ...state, loadingMore: true }
    renderNow()
    void guarded(async () => {
      try {
        const result = await plugin.request('cci.pipelines', {
          mine: state.filter === 'mine',
          repo: state.repo,
          cursor
        })
        state = {
          ...state,
          rows: mergeRows(state.rows, result.rows),
          nextCursor: result.nextCursor,
          // A later page can name repos the first page never mentioned.
          repos: [...new Set([...state.repos, ...result.repos])].sort(),
          actionError: result.error ?? state.actionError
        }
      } finally {
        // Cleared here rather than after the await, so a rejected page leaves paging live
        // instead of stuck on "Loading…" with no way back.
        state = { ...state, loadingMore: false }
      }
    }, 'actionError')
  }

  /** A page shorter than the viewport has no scrollbar, so no scroll gesture will ever come to
   *  ask for the next one. This fetches on its behalf, up to a budget, and marks the state when
   *  that budget runs out so the footer can say why the list stopped growing. */
  function fillViewport(): void {
    const scroller = document.documentElement
    if (!scroller || state.nextCursor === null || state.loadingMore) return
    if (scroller.scrollHeight > scroller.clientHeight) return
    if (autoPages >= AUTO_FILL_LIMIT) {
      if (!state.autoFillExhausted) {
        state = { ...state, autoFillExhausted: true }
        renderNow()
      }
      return
    }
    autoPages += 1
    loadMore()
  }

  async function refreshAll(): Promise<void> {
    await refetchPipelines('merge')
    await refreshExpanded()
    renderNow()
  }

  const dispatch: Dispatch = {
    setFilter(filter: Filter) {
      const wasMine = state.filter === 'mine'
      state = { ...state, filter }
      renderNow()
      if ((filter === 'mine') !== wasMine) void refetchPipelines()
    },
    setRepo(repo: string | null) {
      state = { ...state, repo }
      renderNow()
      void refetchPipelines()
    },
    toggle(row: PipelineRow) {
      if (state.expanded[row.pipelineId]) {
        const expanded = { ...state.expanded }
        delete expanded[row.pipelineId]
        state = { ...state, expanded }
        renderNow()
        return
      }
      void guarded(async () => {
        const result = await plugin.request('cci.pipeline', {
          pipelineId: row.pipelineId,
          slug: row.slug
        })
        state = result.view
          ? { ...state, expanded: { ...state.expanded, [row.pipelineId]: result.view } }
          : { ...state, actionError: result.error ?? state.actionError }
      }, 'actionError')
    },
    expandAll() {
      const targets = expandAllTargets(state)
      if (targets.length === 0) return
      void guarded(async () => {
        const opened: Record<string, BranchView> = {}
        let failure: CircleCIErrorView | undefined
        // Each row gets its own try/catch, like refreshExpanded: one pipeline the token cannot
        // read must not leave the other fourteen shut.
        await Promise.all(
          targets.map(async (row) => {
            try {
              const result = await plugin.request('cci.pipeline', {
                pipelineId: row.pipelineId,
                slug: row.slug
              })
              if (result.view) opened[row.pipelineId] = result.view
              else failure = result.error ?? failure
            } catch (error) {
              failure = workerUnreachable(error)
            }
          })
        )
        state = {
          ...state,
          expanded: { ...state.expanded, ...opened },
          actionError: failure ?? state.actionError
        }
      }, 'actionError')
    },
    collapseAll() {
      state = { ...state, expanded: {} }
      renderNow()
    },
    refresh() {
      // Same guard as the action controls: the button is disabled while this runs, but a
      // double-click dispatches twice before the re-render can take it away.
      if (state.refreshing) return
      state = { ...state, refreshing: true }
      renderNow()
      void (async () => {
        try {
          await refreshAll()
        } finally {
          state = { ...state, refreshing: false }
          renderNow()
        }
      })()
    },
    arm(jobId: string | null) {
      state = { ...state, armed: jobId }
      renderNow()
    },
    approve(workflowId: string, jobId: string) {
      // Cleared the instant Confirm is pressed, not left live through the request round trip —
      // and busy before the first await, so a second click on the (possibly stale) control is a
      // no-op rather than a second approval POST.
      if (state.busy[jobId]) return
      state = { ...state, armed: null, busy: { ...state.busy, [jobId]: true } }
      renderNow()
      void guardedAction(jobId, async () => {
        const result = await plugin.request('cci.approve', { workflowId, jobId })
        if (!result.ok) state = { ...state, actionError: result.error }
      })
    },
    rerun(workflowId: string, fromFailed: boolean) {
      if (state.busy[workflowId]) return
      state = { ...state, busy: { ...state.busy, [workflowId]: true } }
      renderNow()
      void guardedAction(workflowId, async () => {
        const result = await plugin.request('cci.rerun', { workflowId, fromFailed })
        if (!result.ok) state = { ...state, actionError: result.error }
      })
    },
    cancel(workflowId: string) {
      if (state.busy[workflowId]) return
      state = { ...state, busy: { ...state.busy, [workflowId]: true } }
      renderNow()
      void guardedAction(workflowId, async () => {
        const result = await plugin.request('cci.cancel', { workflowId })
        if (!result.ok) state = { ...state, actionError: result.error }
      })
    },
    why(slug: string, jobNumber: number, jobId: string) {
      void guarded(async () => {
        const result = await plugin.request('cci.failures', { slug, jobNumber })
        state = { ...state, failures: { ...state.failures, [jobId]: result.tests } }
      }, 'actionError')
    },
    openExternal(url: string) {
      void orca.shell?.openExternal(url)
    }
  }

  renderNow()
  // The frame's own document scrolls — style.ts gives nothing a height or an overflow, so there
  // is no inner scroller to listen to.
  const scroller = document.documentElement
  if (scroller && typeof document.addEventListener === 'function') {
    document.addEventListener(
      'scroll',
      () => {
        // No budget here: reaching the end is the reader asking, not the dashboard guessing.
        if (atBottom(scroller)) loadMore()
      },
      { passive: true }
    )
  }
  // Registered before the first fetch: a rejected first fetch must not leave refresh dead too.
  // 'branch' is the sidebar panel's cadence; only 'pipelines' is this dashboard's own.
  plugin.on('cci.changed', ({ scope }) => {
    if (scope === 'pipelines') void refreshAll()
  })
  // Nothing is ever queued through `orca.document`, so there is nothing to send back.
  orca.on('editor.flush', () => {})

  await refetchPipelines()
}

void start()
