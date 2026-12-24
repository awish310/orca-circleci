import type { OrcaWorkerApi } from 'orca/worker'
import { chipFor, countsOf, type Chip } from './chip.ts'
import { CircleCI, CircleCIError, type Fetcher, type Job } from './circleci.ts'
import { DASHBOARD_PATH, expandHome, pickFolderWorkspace } from './dashboard/locate.ts'
import { buildBranchView, overallOf, type BranchView, type Overall } from './model.ts'
import { readOriginRemote, slugFromRemote } from './repo.ts'
import type { CircleCIErrorView, PipelineRow, SetupState } from './protocol.ts'

const TOKEN_KEY = 'token'
const CHIP_ID = 'cci'
/** Keeps the panel far below its 512 KiB render budget; one job can hold 884 test records. */
const MAX_FAILURES = 50
/** Rows whose status we resolve eagerly; the rest stay unresolved until scrolled to. */
const STATUS_HEAD = 15
const KNOWN_REPOS = 'repos:known'
const PROJECTS_KEY = 'repos:all'
const PROJECTS_TTL_MS = 24 * 60 * 60 * 1000
const BACKOFF_CEILING_MS = 600_000

/** A settled pipeline is worth checking rarely; one with work in flight is not. */
export function pollIntervalMs(
  overall: Overall,
  settings: { activePollSeconds: number; idlePollSeconds: number }
): number {
  const active = overall === 'running' || overall === 'held'
  return (active ? settings.activePollSeconds : settings.idlePollSeconds) * 1000
}

/** Doubles on a rate limit, capped, so a throttled token does not get hammered. */
export function backoffMs(current: number): number {
  return Math.min(current * 2, BACKOFF_CEILING_MS)
}

/**
 * Playwright puts only `[[ATTACHMENT|…]]` pointers in `message`, which are useless in a panel
 * that cannot fetch them. Strip them; what is left is the real assertion text, or nothing.
 */
function cleanMessage(message: string): string {
  return message.replace(/\[\[ATTACHMENT\|[^\]]*\]\]/g, '').replace(/\s+/g, ' ').trim()
}

const fetcher: Fetcher = (url, init) =>
  fetch(url, init as RequestInit) as unknown as ReturnType<Fetcher>

function publishChip(orca: OrcaWorkerApi, chip: Chip): Promise<unknown> {
  return orca.host.call('statusBar.update', { id: CHIP_ID, ...chip })
}

/** `statusBar.update` is desktop-only and can reject; a rejection here must never take down
 *  activation, the poll loop, or any handler — the chip is a nicety, not a dependency. */
function publish(orca: OrcaWorkerApi, chip: Chip): Promise<void> {
  return publishChip(orca, chip).then(
    () => undefined,
    () => undefined
  )
}

const readFile = async (path: string): Promise<string> => {
  const fs = await import('node:fs/promises')
  return fs.readFile(path, 'utf8')
}

type Target = { slug: string; repo: string; branch: string }

function errorView(error: unknown): CircleCIErrorView {
  if (error instanceof CircleCIError) return { kind: error.kind, message: error.message }
  return { kind: 'unknown', message: (error as Error)?.message ?? 'Unknown error' }
}

/** The focused workspace, resolved to a CircleCI project. `readContext` has no path, so join. */
async function resolveTarget(orca: OrcaWorkerApi): Promise<Target | null> {
  const context = await orca.host.call('workspace.readContext')
  if (!context || typeof context.branch !== 'string') return null

  const listed = await orca.host.call('workspace.list')
  const row = listed.workspaces.find((w) => w.id === context.workspaceId)
  if (!row?.path) return null

  const remote = await readOriginRemote(row.path, readFile)
  const slug = remote ? slugFromRemote(remote) : null
  if (!slug) return null

  return { slug, repo: slug.split('/').slice(2).join('/'), branch: context.branch }
}

/**
 * Notifies only on a transition, and only for a branch open in Orca. Last-seen status lives in
 * storage so a worker restart — which happens on every save — stays silent.
 */
async function announceTo(
  orca: OrcaWorkerApi,
  repo: string,
  branch: string,
  view: BranchView
): Promise<void> {
  const settings = await orca.settings.get()
  const wantHold = settings.notifyOnHold !== false
  const wantFailure = settings.notifyOnFailure !== false

  for (const workflow of view.workflows) {
    const key = `seen:${repo}:${branch}:${workflow.id}`
    const before = await orca.storage.get(key)
    await orca.storage.set(key, workflow.status)
    // Never-seen counts as a transition: a hold already waiting when Orca opened is exactly what
    // the user wants told. Storage is what keeps a restart from repeating it.
    if (before === workflow.status) continue

    if (wantFailure && workflow.status === 'failed') {
      void orca.host.call('notifications.show', {
        title: `${repo} — ${workflow.name} failed`,
        body: `on ${branch}`
      })
    }
    if (wantHold && workflow.status === 'on_hold' && workflow.heldJobs.length > 0) {
      void orca.host.call('notifications.show', {
        title: `${repo} — approval needed`,
        body: `${workflow.heldJobs.map((j) => j.name).join(', ')} on ${branch}`
      })
    }
  }
}

/** One background check of the focused branch. Drives notifications when no panel is open. */
export async function pollOnce(orca: OrcaWorkerApi): Promise<Overall | null> {
  const stored = await orca.secrets.get(TOKEN_KEY)
  if (!stored) {
    await publish(orca, chipFor(null))
    return null
  }

  const where = await resolveTarget(orca)
  if (!where) {
    await publish(orca, chipFor(null))
    return null
  }

  try {
    const view = await loadPipelineView(new CircleCI(stored, fetcher), where.slug, where.branch)
    if (!view) {
      await publish(orca, chipFor(null))
      return null
    }
    await announceTo(orca, where.repo, where.branch, view)
    await publish(orca, chipFor(countsOf(view)))
    // Only an open dashboard cares; a panel-less, poll-only session never posts this otherwise.
    orca.panels.post('cci.changed', { scope: 'branch' })
    return view.overall
  } catch {
    await publish(orca, chipFor(null))
    return null
  }
}

/**
 * Opens the dashboard in the one folder workspace the person configured, never the focused
 * worktree — a fallback there would scatter dashboard tabs across every repo.
 */
async function openDashboard(orca: OrcaWorkerApi): Promise<void> {
  const notifyFailure = (body: string) => orca.host.call('notifications.show', { title: 'CircleCI', body })

  const settings = await orca.settings.get()
  const configured = typeof settings.dashboardFolder === 'string' ? settings.dashboardFolder : '~/CircleCI'
  const os = await import('node:os')
  const folder = expandHome(configured, os.homedir())

  const listed = await orca.host.call('workspace.list')
  const picked = pickFolderWorkspace(listed.workspaces, folder)
  if (!picked) {
    await notifyFailure(`Add ${folder} to Orca as a folder workspace to open the dashboard.`)
    return
  }

  const dir = DASHBOARD_PATH.slice(0, DASHBOARD_PATH.lastIndexOf('/'))
  const filePath = `${picked.path}/${DASHBOARD_PATH}`
  const fs = await import('node:fs/promises')
  try {
    await fs.mkdir(`${picked.path}/${dir}`, { recursive: true })
    const exists = await fs.access(filePath).then(
      () => true,
      () => false
    )
    if (!exists) await fs.writeFile(filePath, '')
  } catch (error) {
    await notifyFailure(`Could not write the dashboard file: ${(error as Error).message}`)
    return
  }

  await orca.host.call('workspace.open', { workspaceId: picked.id })
  await orca.host.call('editor.open', { workspaceId: picked.id, path: DASHBOARD_PATH })
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const token = async (): Promise<string | null> => orca.secrets.get(TOKEN_KEY)

  const target = (): Promise<Target | null> => resolveTarget(orca)

  void startPolling(orca)
  void startDashboardRefresh(orca)

  orca.commands.register('cci.open', () => openDashboard(orca))

  orca.panels.handle('cci.status', async (): Promise<{ state: SetupState }> => {
    if (!(await token())) {
      // Say so before they paste a token that cannot be kept, not after.
      const protection = await orca.host.call('secrets.protection')
      return { state: protection?.status === 'unavailable' ? 'secretsUnavailable' : 'noToken' }
    }

    const context = await orca.host.call('workspace.readContext')
    if (!context) return { state: 'noWorkspace' }

    return { state: (await target()) ? 'ready' : 'noSlug' }
  })

  orca.panels.handle('cci.setToken', async ({ token: value }) => {
    const protection = await orca.host.call('secrets.protection')
    if (protection?.status === 'unavailable') {
      return {
        ok: false,
        error:
          'Orca cannot store secrets on this machine — no OS key store is available, so the token would be lost.'
      }
    }
    await orca.secrets.set(TOKEN_KEY, value)
    return { ok: true }
  })

  /** Every write shares this shape: typed error out, never a rejection into the panel. */
  const write = async (run: (client: CircleCI) => Promise<unknown>) => {
    const stored = await token()
    if (!stored) return { ok: false, error: { kind: 'auth' as const, message: 'No token stored.' } }
    try {
      await run(new CircleCI(stored, fetcher))
      // Either surface may be the one the user acted from; post both so whichever is open refreshes.
      orca.panels.post('cci.changed', { scope: 'branch' })
      orca.panels.post('cci.changed', { scope: 'pipelines' })
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorView(error) }
    }
  }

  /** Status lives on a pipeline's workflows, so each badge costs a request. Cap and cache it. */
  const resolveStatus = async (
    client: CircleCI,
    pipelineId: string
  ): Promise<Pick<PipelineRow, 'status' | 'hasHold'>> => {
    const cached = await orca.storage.get(`status:${pipelineId}`)
    // Entries written before `hasHold` existed are bare status strings.
    if (typeof cached === 'string') return { status: cached as PipelineRow['status'], hasHold: false }
    if (cached !== null && typeof cached === 'object' && 'status' in cached) {
      return cached as Pick<PipelineRow, 'status' | 'hasHold'>
    }

    const workflows = await client.listWorkflows(pipelineId)
    const status = overallOf(workflows)
    // A failed pipeline can still hold a gate — one workflow failed while another waits — so the
    // hold is cached alongside the status rather than inferred back from it.
    const hasHold = workflows.some((w) => w.status === 'on_hold')
    // Only terminal results are cacheable. Caching `running` or `held` would freeze that row at
    // the status it happened to have the first time it was ever seen.
    if (status === 'passed' || status === 'failed') {
      await orca.storage.set(`status:${pipelineId}`, { status, hasHold })
    }
    return { status, hasHold }
  }

  /**
   * Notifies only on a transition, and only for a branch open in Orca. Last-seen status lives in
   * storage so a worker restart — which happens on every save — stays silent.
   */
  const announce = (repo: string, branch: string, view: BranchView): Promise<void> =>
    announceTo(orca, repo, branch, view)

  /** The authoritative project list, cached for a day: it is a heavy response and the set of
   *  repos in an org barely moves. Never throws — a token or plan without Insights just falls
   *  back to the repos the feeds have named. */
  const orgProjects = async (client: CircleCI, orgSlug: string): Promise<string[]> => {
    const cached = await orca.storage.get(PROJECTS_KEY)
    if (cached !== null && typeof cached === 'object' && 'at' in cached) {
      const entry = cached as { at: number; names: string[] }
      if (Date.now() - entry.at < PROJECTS_TTL_MS) return entry.names
    }
    try {
      const names = await client.listProjects(orgSlug)
      if (names.length > 0) await orca.storage.set(PROJECTS_KEY, { at: Date.now(), names })
      return names
    } catch {
      return []
    }
  }

  /** What the repo dropdown offers. The project list is authoritative when it answers; the repos
   *  seen in feeds are the floor under it, since a page only names what built recently and a
   *  project page names exactly one. */
  const repoList = async (seen: string[], fromApi: string[], excluded: Set<string>): Promise<string[]> => {
    const stored = await orca.storage.get(KNOWN_REPOS)
    const known = new Set(
      Array.isArray(stored) ? stored.filter((r): r is string => typeof r === 'string') : []
    )
    const before = known.size
    for (const name of seen) known.add(name)
    if (known.size !== before) await orca.storage.set(KNOWN_REPOS, [...known].sort())
    // The API's names are unioned in but not persisted — they are refetched daily, so a project
    // that disappears there must not be kept alive forever by this cache.
    // Excluded repos are dropped from the list, not just from the rows: offering one only ever
    // produced an empty table.
    return [...new Set([...known, ...fromApi])].filter((name) => !excluded.has(name)).sort()
  }

  orca.panels.handle('cci.pipelines', async ({ mine, repo, cursor }) => {
    const checkedAt = Date.now()
    const stored = await token()
    if (!stored) return { rows: [], nextCursor: null, repos: [], checkedAt }

    const settings = await orca.settings.get()
    // No fallback: an org is a specific person's account, and a guessed one either 404s or lists
    // a stranger's pipelines. Better to say what is missing.
    const orgSlug = typeof settings.orgSlug === 'string' ? settings.orgSlug.trim() : ''
    if (orgSlug === '') {
      return {
        rows: [],
        nextCursor: null,
        repos: [],
        checkedAt,
        error: {
          kind: 'notConfigured' as const,
          message: 'Set the organization slug in the CircleCI plugin settings, like gh/your-org.'
        }
      }
    }
    const excluded = new Set(
      String(settings.excludedRepos ?? '')
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean)
    )

    const client = new CircleCI(stored, fetcher)
    try {
      const page =
        repo === null
          ? await client.listOrgPipelines(orgSlug, mine, cursor)
          : await client.listProjectPipelines(`${orgSlug}/${repo}`, mine, cursor)
      const repos = await repoList(
        page.pipelines.map((p) => p.repo),
        await orgProjects(client, orgSlug),
        excluded
      )

      const kept = page.pipelines.filter(
        (p) => !excluded.has(p.repo) && (repo === null || p.repo === repo)
      )

      const head = kept.slice(0, STATUS_HEAD)
      const statuses = await Promise.all(
        head.map((p) =>
          resolveStatus(client, p.id).catch(() => ({ status: 'unresolved' as const, hasHold: false }))
        )
      )

      const rows: PipelineRow[] = kept.map((p, index) => ({
        pipelineId: p.id,
        number: p.number,
        slug: p.slug,
        repo: p.repo,
        branch: p.branch ?? '',
        createdAt: p.createdAt,
        triggeredBy: p.triggeredBy,
        status: index < STATUS_HEAD ? statuses[index].status : 'unresolved',
        hasHold: index < STATUS_HEAD ? statuses[index].hasHold : false
      }))

      return { rows, nextCursor: page.nextPageToken, repos, checkedAt }
    } catch (error) {
      return { rows: [], nextCursor: null, repos: [], checkedAt, error: errorView(error) }
    }
  })

  orca.panels.handle('cci.pipeline', async ({ pipelineId, slug }) => {
    const stored = await token()
    const repo = slug.split('/').slice(2).join('/')
    if (!stored) return { repo, branch: '', view: null }

    const client = new CircleCI(stored, fetcher)
    try {
      const pipeline = await client.getPipeline(pipelineId)
      const workflows = await client.listWorkflows(pipeline.id)
      const jobLists = await Promise.all(workflows.map((x) => client.listJobs(x.id)))
      const jobsByWorkflow: Record<string, Job[]> = {}
      workflows.forEach((x, i) => {
        jobsByWorkflow[x.id] = jobLists[i]
      })
      return {
        repo,
        branch: pipeline.branch ?? '',
        view: buildBranchView(pipeline, workflows, jobsByWorkflow)
      }
    } catch (error) {
      return { repo, branch: '', view: null, error: errorView(error) }
    }
  })

  orca.panels.handle('cci.failures', async ({ slug, jobNumber }) => {
    const stored = await token()
    if (!stored) return { tests: [], truncated: false }

    try {
      const all = await new CircleCI(stored, fetcher).listFailedTests(slug, jobNumber)
      return {
        tests: all.slice(0, MAX_FAILURES).map((t) => ({
          classname: t.classname,
          name: t.name,
          message: cleanMessage(t.message)
        })),
        truncated: all.length > MAX_FAILURES
      }
    } catch {
      return { tests: [], truncated: false }
    }
  })

  orca.panels.handle('cci.approve', ({ workflowId, jobId }) =>
    write((client) => client.approve(workflowId, jobId))
  )

  orca.panels.handle('cci.rerun', ({ workflowId, fromFailed }) =>
    write((client) => client.rerun(workflowId, { fromFailed }))
  )

  orca.panels.handle('cci.cancel', ({ workflowId }) =>
    write((client) => client.cancel(workflowId))
  )

  orca.panels.handle('cci.branch', async () => {
    const checkedAt = Date.now()
    const where = await target()
    const stored = await token()

    if (!where || !stored) {
      return { repo: '', branch: '', view: null, checkedAt }
    }

    const client = new CircleCI(stored, fetcher)
    try {
      const view = await loadPipelineView(client, where.slug, where.branch)
      if (view) await announce(where.repo, where.branch, view)
      return { repo: where.repo, branch: where.branch, view, checkedAt }
    } catch (error) {
      return {
        repo: where.repo,
        branch: where.branch,
        view: null,
        error: errorView(error),
        checkedAt
      }
    }
  })

  // Re-published here, after every handler above, because `statusBar.update` does not survive
  // an Orca restart — and a rejection must never stop handlers from being registered (C1).
  void publish(orca, chipFor(null))
}

/** The newest pipeline on a branch, with every workflow's jobs fetched concurrently. */
async function loadPipelineView(
  client: CircleCI,
  slug: string,
  branch: string
): Promise<BranchView | null> {
  const pipelines = await client.listPipelines(slug, branch)
  const newest = pipelines[0]
  if (!newest) return null

  const workflows = await client.listWorkflows(newest.id)
  const jobLists = await Promise.all(workflows.map((w) => client.listJobs(w.id)))

  const jobsByWorkflow: Record<string, Job[]> = {}
  workflows.forEach((workflow, index) => {
    jobsByWorkflow[workflow.id] = jobLists[index]
  })

  return buildBranchView(newest, workflows, jobsByWorkflow)
}

/** Reschedules itself at an interval that follows the pipeline's state, backing off on 429s. */
function startPolling(orca: OrcaWorkerApi): void {
  let delay = 0

  const tick = async (): Promise<void> => {
    try {
      const settings = await orca.settings.get()
      const overall = await pollOnce(orca)
      delay =
        overall === null
          ? backoffMs(delay)
          : pollIntervalMs(overall, {
              activePollSeconds: Number(settings.activePollSeconds ?? 15),
              idlePollSeconds: Number(settings.idlePollSeconds ?? 60)
            })
    } catch {
      // pollOnce no longer throws, but the timer must re-arm even if something upstream does.
      delay = backoffMs(delay)
    }
    timer = setTimeout(() => void tick(), delay)
    timer.unref?.()
  }

  void orca.settings.get().then((settings) => {
    delay = Number(settings.idlePollSeconds ?? 60) * 1000
    timer = setTimeout(() => void tick(), delay)
    timer.unref?.()
  })

  let timer = setTimeout(() => undefined, 0)
  timer.unref?.()
}

/**
 * Drives the dashboard's own staleness fix, independent of any focused workspace — the org-wide
 * list has nothing to do with a branch poll. A post costs nothing by itself; the fetch only
 * happens if a dashboard is actually open to react to it.
 */
function startDashboardRefresh(orca: OrcaWorkerApi): void {
  let timer: ReturnType<typeof setTimeout>

  const schedule = (minutes: number): void => {
    timer = setTimeout(tick, minutes * 60_000)
    timer.unref?.()
  }

  const tick = (): void => {
    orca.panels.post('cci.changed', { scope: 'pipelines' })
    void orca.settings.get().then((settings) => schedule(Number(settings.pipelinesPollMinutes ?? 5)))
  }

  void orca.settings.get().then((settings) => schedule(Number(settings.pipelinesPollMinutes ?? 5)))

  timer = setTimeout(() => undefined, 0)
  timer.unref?.()
}
