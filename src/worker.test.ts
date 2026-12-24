import { assert, hostError, mockHost, mountWorker, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { DASHBOARD_PATH } from './dashboard/locate.ts'
import * as worker from './worker.ts'

const CAPABILITIES = [
  'secrets:own',
  'workspace:read',
  'storage:own',
  'settings:own',
  'notifications:show',
  'workspace:write'
]

const WEB_WF = 'f734e364-5315-43dc-83c3-20a55fa19831'
const TESTS_WF = 'fdce4e5c-3cc2-4d55-9e11-e99973e5c2ae'
const SETUP_WF = '89bdef9d-cc01-4d52-be5c-97eb217e19e5'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))

const CONFIG = `[remote "origin"]\n\turl = git@github.com:acme/web-app.git\n`

/** Swaps global fetch for the test and answers from a path table. */
function serve(table: Record<string, unknown>, status = 200) {
  const urls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    urls.push(String(url))
    const key = Object.keys(table).find((k) => String(url).includes(k))
    return { status, json: async () => (key ? table[key] : { items: [] }) }
  }) as unknown as typeof globalThis.fetch
  return { urls, restore: () => void (globalThis.fetch = original) }
}

const PIPELINE_SERVER = {
  '/workflow/f734e364': { items: (fixture(`jobs_${WEB_WF}.json`) as { items: unknown[] }).items },
  '/workflow/fdce4e5c': { items: (fixture(`jobs_${TESTS_WF}.json`) as { items: unknown[] }).items },
  '/workflow/89bdef9d': { items: (fixture(`jobs_${SETUP_WF}.json`) as { items: unknown[] }).items },
  '/workflow': fixture('wf.json'),
  '/pipeline?branch': fixture('pipes.json'),
  '/pipeline': fixture('pipes.json')
}

function host(options: Parameters<typeof mockHost>[0] = {}) {
  return mockHost({
    capabilities: CAPABILITIES,
    ...options,
    results: {
      'workspace.readContext': { workspaceId: 'ws1', branch: 'master', displayName: 'web-app', terminals: [] },
      'workspace.list': {
        workspaces: [
          { id: 'ws1', kind: 'worktree', name: 'web-app', path: '/repo', branch: 'master', hostId: 'local' }
        ],
        truncated: false
      },
      'secrets.protection': { status: 'os-keyring' },
      ...(options.results ?? {})
    }
  })
}

// readOriginRemote reads the real filesystem in the worker, so point it at a temp repo.
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
const repoDir = mkdtempSync(`${tmpdir()}/cci-`)
mkdirSync(`${repoDir}/.git`, { recursive: true })
writeFileSync(`${repoDir}/.git/config`, CONFIG)

function hostAtRepo(options: Parameters<typeof mockHost>[0] = {}) {
  return host({
    ...options,
    // No default ships in the manifest any more, so every dashboard test states its own org.
    settings: { orgSlug: 'gh/acme', ...((options.settings ?? {}) as Record<string, unknown>) },
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws1', kind: 'worktree', name: 'web-app', path: repoDir, branch: 'master', hostId: 'local' }
        ],
        truncated: false
      },
      ...(options.results ?? {})
    } as Record<string, unknown>
  })
}

test('cci.status is "noToken" before a token is stored', async () => {
  const w = await mountWorker(worker, { host: host() })
  assert.equal((await w.request('cci.status')).state, 'noToken')
})

test('cci.setToken writes to secrets and status becomes "ready"', async () => {
  const h = hostAtRepo()
  const w = await mountWorker(worker, { host: h })

  const result = await w.request('cci.setToken', { token: 'CCIPAT_x' })
  assert.equal(result.ok, true)
  assert.equal(h.data().secrets.token, 'CCIPAT_x')
  assert.equal((await w.request('cci.status')).state, 'ready')
})

test('cci.setToken reports secretsUnavailable when the keyring is missing', async () => {
  const h = host({ results: { 'secrets.protection': { status: 'unavailable' } } })
  const w = await mountWorker(worker, { host: h })

  const result = await w.request('cci.setToken', { token: 'CCIPAT_x' })
  assert.equal(result.ok, false)
  assert.match(result.error ?? '', /store/i)
  assert.equal(h.data().secrets.token, undefined)
})

test('cci.status is "noWorkspace" when workspace.readContext answers null', async () => {
  const h = host({
    secrets: { token: 'CCIPAT_x' },
    results: { 'workspace.readContext': null }
  })
  const w = await mountWorker(worker, { host: h })
  assert.equal((await w.request('cci.status')).state, 'noWorkspace')
})

test('cci.status is "noSlug" when the workspace has no GitHub origin', async () => {
  const bare = mkdtempSync(`${tmpdir()}/cci-bare-`)
  const h = host({
    secrets: { token: 'CCIPAT_x' },
    results: {
      'workspace.list': {
        workspaces: [
          { id: 'ws1', kind: 'worktree', name: 'x', path: bare, branch: 'master', hostId: 'local' }
        ],
        truncated: false
      }
    }
  })
  const w = await mountWorker(worker, { host: h })
  assert.equal((await w.request('cci.status')).state, 'noSlug')
})

test('cci.branch joins readContext.workspaceId to workspace.list for the path', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.branch')

    assert.equal(result.repo, 'web-app')
    assert.equal(result.branch, 'master')
    assert.equal(result.view?.pipelineNumber, 13081)
    assert.deepEqual(result.view?.workflows.map((x) => x.name), ['web', 'tests', 'setup'])
    assert.equal(result.view?.overall, 'failed')
  } finally {
    server.restore()
  }
})

test('cci.branch surfaces a 401 as an auth error rather than throwing', async () => {
  const server = serve({}, 401)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'bad' } }) })
    const result = await w.request('cci.branch')

    assert.equal(result.error?.kind, 'auth')
    assert.equal(result.view, null)
  } finally {
    server.restore()
  }
})

test('cci.branch returns a null view and no error when the branch has no pipelines', async () => {
  const server = serve({ '/pipeline': { items: [] } })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.branch')

    assert.equal(result.view, null)
    assert.equal(result.error, undefined)
  } finally {
    server.restore()
  }
})

test('the token never appears in anything the worker posts to panels', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_secret' } }) })
    await w.request('cci.branch')

    assert.ok(!JSON.stringify(w.posts).includes('CCIPAT_secret'))
    assert.ok(!w.logs.join('\n').includes('CCIPAT_secret'))
  } finally {
    server.restore()
  }
})

test('cci.failures returns only the two real failures from the 884-record fixture', async () => {
  const server = serve({ '/tests': fixture('tests.json') })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.failures', { slug: 'gh/acme/web-app', jobNumber: 119575 })

    assert.equal(result.tests.length, 2)
    assert.equal(result.truncated, false)
  } finally {
    server.restore()
  }
})

test('cci.failures strips Playwright attachment markers from the message', async () => {
  const server = serve({ '/tests': fixture('tests.json') })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.failures', { slug: 'gh/acme/web-app', jobNumber: 119575 })

    for (const t of result.tests) {
      assert.ok(!t.message.includes('[[ATTACHMENT'), `attachment marker leaked: ${t.message}`)
    }
  } finally {
    server.restore()
  }
})

test('cci.failures truncates past 50 failures and flags truncated', async () => {
  const many = {
    items: Array.from({ length: 80 }, (_, i) => ({
      classname: `spec-${i}.ts`,
      name: `case ${i}`,
      result: 'failure',
      message: 'boom',
      run_time: 1
    }))
  }
  const server = serve({ '/tests': many })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.failures', { slug: 'gh/acme/web-app', jobNumber: 1 })

    assert.equal(result.tests.length, 50)
    assert.equal(result.truncated, true)
  } finally {
    server.restore()
  }
})

test('cci.failures requests the given slug, not the focused workspace repo', async () => {
  const server = serve({ '/tests': fixture('tests.json') })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    await w.request('cci.failures', { slug: 'gh/acme/nova-orm', jobNumber: 119575 })

    assert.ok(server.urls.some((u) => u.includes('gh/acme/nova-orm')))
  } finally {
    server.restore()
  }
})

test('cci.failures never ships the full 884-record payload to the panel', async () => {
  const server = serve({ '/tests': fixture('tests.json') })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 'CCIPAT_x' } }) })
    const result = await w.request('cci.failures', { slug: 'gh/acme/web-app', jobNumber: 119575 })

    // The source response is ~238 KB; the panel's hard limit is 512 KB for the whole render.
    assert.ok(JSON.stringify(result).length < 8_000, 'failure payload too large for the panel')
  } finally {
    server.restore()
  }
})

const ORG_PAGE = (count: number, repos: string[] = ['web-app']) => ({
  items: Array.from({ length: count }, (_, i) => ({
    id: `p${i}`,
    number: 1000 + i,
    project_slug: `gh/acme/${repos[i % repos.length]}`,
    vcs: { branch: i % 2 ? 'master' : 'feature/x' },
    created_at: '2026-12-11T09:00:00Z',
    trigger: { actor: { login: 'awish310' } }
  }))
})

function orgServe(count: number, repos?: string[]) {
  const urls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    urls.push(u)
    if (u.includes('/pipeline?org-slug')) return { status: 200, json: async () => ORG_PAGE(count, repos) }
    // Scoping to a repo now asks that project directly, so this has to answer for it too.
    const project = /\/project\/[^/]+\/[^/]+\/([^/?]+)\/pipeline/.exec(u)
    if (project) return { status: 200, json: async () => ORG_PAGE(count, [project[1]!]) }
    if (u.includes('/workflow')) return { status: 200, json: async () => fixture('wf.json') }
    return { status: 200, json: async () => ({ items: [] }) }
  }) as unknown as typeof globalThis.fetch
  return { urls, restore: () => void (globalThis.fetch = original) }
}

/** Serves the org feed and a project feed from separate stubs, so a test can prove which one a
 *  request actually reached. `org` is mutable: a later poll can stop naming a repo. */
function repoServe(org: { count: number; repos: string[] }, project: { count: number; repo: string }) {
  const urls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    urls.push(u)
    if (u.includes('/pipeline?org-slug')) return { status: 200, json: async () => ORG_PAGE(org.count, org.repos) }
    if (u.includes('/project/') && u.includes('/pipeline')) {
      return { status: 200, json: async () => ORG_PAGE(project.count, [project.repo]) }
    }
    if (u.includes('/workflow')) return { status: 200, json: async () => fixture('wf.json') }
    return { status: 200, json: async () => ({ items: [] }) }
  }) as unknown as typeof globalThis.fetch
  return { urls, restore: () => void (globalThis.fetch = original) }
}

/** `summary` null stands for a token that cannot read Insights at all. */
function insightsServe(summary: unknown, orgRepos: string[] = ['web-app']) {
  const urls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    urls.push(u)
    if (u.includes('/insights/')) {
      return { status: summary === null ? 403 : 200, json: async () => summary }
    }
    if (u.includes('/pipeline?org-slug')) return { status: 200, json: async () => ORG_PAGE(2, orgRepos) }
    if (u.includes('/workflow')) return { status: 200, json: async () => fixture('wf.json') }
    return { status: 200, json: async () => ({ items: [] }) }
  }) as unknown as typeof globalThis.fetch
  return { urls, restore: () => void (globalThis.fetch = original) }
}

test('the repo list is the org project list, not only what has built lately', async () => {
  const s = insightsServe({ all_projects: ['api-users', 'nova-orm', 'web-app'] })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    // Only web-app appears in the feed; the other two have to come from the project list.
    assert.deepEqual(result.repos, ['api-users', 'nova-orm', 'web-app'])
  } finally {
    s.restore()
  }
})

test('an insights body that names projects the other way still fills the list', async () => {
  const s = insightsServe({ org_project_data: [{ project_name: 'api-users' }, { project_name: 'nova-orm' }] })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    assert.deepEqual(result.repos, ['api-users', 'nova-orm', 'web-app'])
  } finally {
    s.restore()
  }
})

test('a token that cannot read insights still lists the repos it has seen', async () => {
  const s = insightsServe(null, ['web-app', 'api-users'])
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    assert.deepEqual(result.repos, ['api-users', 'web-app'])
    assert.equal(result.error, undefined, 'no project list is not a table-blocking failure')
    assert.ok(result.rows.length > 0, 'and the rows must still arrive')
  } finally {
    s.restore()
  }
})

test('the project list is fetched once, not once per page of pipelines', async () => {
  const s = insightsServe({ all_projects: ['web-app'] })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: false, repo: null })
    await w.request('cci.pipelines', { mine: false, repo: null, cursor: 'page-2' })

    assert.equal(s.urls.filter((u) => u.includes('/insights/')).length, 1)
  } finally {
    s.restore()
  }
})

test('with no organization slug set, the dashboard says so instead of guessing one', async () => {
  const s = serve({})
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { orgSlug: '' } })
    })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    assert.equal(result.error?.kind, 'notConfigured')
    // A guessed org is someone else's: it would 404, or worse, quietly list a stranger's work.
    assert.deepEqual(s.urls, [], 'nothing may be fetched until the org is known')
  } finally {
    s.restore()
  }
})

test('excludedRepos removes a project the API lists, not just one that has built', async () => {
  const s = insightsServe({ all_projects: ['api-users', 'web-app'] })
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { excludedRepos: 'api-users' } })
    })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    assert.deepEqual(result.repos, ['web-app'])
  } finally {
    s.restore()
  }
})

test('picking a repo fetches that project instead of filtering the org feed', async () => {
  const s = repoServe({ count: 6, repos: ['web-app'] }, { count: 4, repo: 'api-users' })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: false, repo: 'api-users' })

    assert.ok(s.urls.some((u) => u.includes('/project/gh/acme/api-users/pipeline')), s.urls[0])
    assert.ok(s.urls.every((u) => !u.includes('org-slug')), 'the org feed must not be fetched at all')
    // The org feed holds nothing but web-app here — filtering it is what produced an empty table.
    assert.equal(result.rows.length, 4)
    assert.ok(result.rows.every((r) => r.repo === 'api-users'))
  } finally {
    s.restore()
  }
})

test('mine narrows a repo fetch at CircleCI rather than after the fact', async () => {
  const s = repoServe({ count: 6, repos: ['web-app'] }, { count: 4, repo: 'api-users' })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: true, repo: 'api-users' })
    assert.ok(s.urls.some((u) => u.includes('/project/gh/acme/api-users/pipeline/mine')), s.urls[0])
  } finally {
    s.restore()
  }
})

test('the repo list survives picking a repo, so another one can be picked next', async () => {
  const s = repoServe({ count: 6, repos: ['web-app', 'api-users'] }, { count: 4, repo: 'api-users' })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: false, repo: null })
    const scoped = await w.request('cci.pipelines', { mine: false, repo: 'api-users' })

    // A project page names exactly one repo; rebuilding the list from it would strand you there.
    assert.deepEqual(scoped.repos, ['api-users', 'web-app'])
  } finally {
    s.restore()
  }
})

test('a repo that has not built lately stays in the list once it has been seen', async () => {
  const org = { count: 6, repos: ['web-app', 'api-users'] }
  const s = repoServe(org, { count: 0, repo: 'api-users' })
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: false, repo: null })
    org.repos = ['web-app']
    const later = await w.request('cci.pipelines', { mine: false, repo: null })

    assert.deepEqual(later.repos, ['api-users', 'web-app'])
  } finally {
    s.restore()
  }
})

test('a repo named in excludedRepos is not offered in the list either', async () => {
  const org = { count: 6, repos: ['web-app', 'api-users'] }
  const s = repoServe(org, { count: 0, repo: 'api-users' })
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { excludedRepos: 'api-users' } })
    })
    const result = await w.request('cci.pipelines', { mine: false, repo: null })

    // Its rows were already dropped; leaving it selectable only offered an empty table.
    assert.deepEqual(result.repos, ['web-app'])
  } finally {
    s.restore()
  }
})

test('cci.pipelines requests mine=true by default', async () => {
  const s = orgServe(3)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: true, repo: null })
    assert.ok(s.urls[0].includes('mine=true'), s.urls[0])
  } finally {
    s.restore()
  }
})

test('cci.pipelines with mine=false requests everyone', async () => {
  const s = orgServe(3)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: false, repo: null })
    assert.ok(s.urls[0].includes('mine=false'), s.urls[0])
  } finally {
    s.restore()
  }
})

test('cci.pipelines resolves status for only the first 15 rows', async () => {
  const s = orgServe(40)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.equal(result.rows.length, 40)
    assert.equal(s.urls.filter((u) => u.includes('/workflow')).length, 15)
  } finally {
    s.restore()
  }
})

test('rows past the first 15 report status "unresolved", never "passed"', async () => {
  const s = orgServe(40)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.ok(result.rows.slice(15).every((r) => r.status === 'unresolved'))
  } finally {
    s.restore()
  }
})

test('a resolved status is reused from storage on the next call', async () => {
  const s = orgServe(3)
  try {
    const h = hostAtRepo({ secrets: { token: 't' } })
    const w = await mountWorker(worker, { host: h })
    await w.request('cci.pipelines', { mine: true, repo: null })
    const after = s.urls.filter((u) => u.includes('/workflow')).length
    await w.request('cci.pipelines', { mine: true, repo: null })

    assert.equal(s.urls.filter((u) => u.includes('/workflow')).length, after)
  } finally {
    s.restore()
  }
})

test('cci.pipelines filters to a single repo when repo is given', async () => {
  const s = orgServe(6, ['web-app', 'api-users'])
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: 'api-users' })

    assert.ok(result.rows.every((r) => r.repo === 'api-users'))
    assert.ok(result.rows.length > 0)
  } finally {
    s.restore()
  }
})

test('cci.pipelines omits repos named in excludedRepos', async () => {
  const s = orgServe(6, ['web-app', 'api-users'])
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { excludedRepos: 'api-users' } })
    })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.ok(result.rows.every((r) => r.repo !== 'api-users'))
  } finally {
    s.restore()
  }
})

test('cci.pipelines rows carry the triggering actor', async () => {
  const s = orgServe(1)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.equal(result.rows[0]?.triggeredBy, 'awish310')
  } finally {
    s.restore()
  }
})

test('repos lists every distinct repo in the page, sorted', async () => {
  const s = orgServe(6, ['web-app', 'api-users'])
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.deepEqual(result.repos, ['api-users', 'web-app'])
  } finally {
    s.restore()
  }
})

test('cci.pipeline returns the same BranchView shape as cci.branch', async () => {
  const s = orgServe(1)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipeline', {
      pipelineId: 'p0',
      slug: 'gh/acme/web-app'
    })

    assert.equal(result.repo, 'web-app')
    assert.ok(Array.isArray(result.view?.workflows))
  } finally {
    s.restore()
  }
})

test('cci.pipelines reports an empty page as "not following", not an error', async () => {
  const s = orgServe(0)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.pipelines', { mine: true, repo: null })

    assert.deepEqual(result.rows, [])
    assert.equal(result.error, undefined)
  } finally {
    s.restore()
  }
})

const notifications = (w: { host: { callsOf(m: string): unknown[] } }) =>
  w.host.callsOf('notifications.show') as { title: string; body?: string }[]

test('a job entering on_hold notifies once and not again on the next poll', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const h = hostAtRepo({ secrets: { token: 't' } })
    const w = await mountWorker(worker, { host: h })

    await w.request('cci.branch')
    await w.request('cci.branch')

    const held = notifications(w).filter((n) => /approval|hold/i.test(n.title + (n.body ?? '')))
    assert.equal(held.length, 1, `expected one hold notification, got ${held.length}`)
  } finally {
    server.restore()
  }
})

test('a workflow transitioning to failed notifies', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.branch')

    assert.ok(
      notifications(w).some((n) => /fail/i.test(n.title + (n.body ?? ''))),
      'no failure notification'
    )
  } finally {
    server.restore()
  }
})

test('a worker restart does not re-announce statuses already seen', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const h = hostAtRepo({ secrets: { token: 't' } })
    const first = await mountWorker(worker, { host: h })
    await first.request('cci.branch')
    const seen = notifications(first).length
    assert.ok(seen > 0)

    // A save restarts the worker; last-seen status lives in storage, so it must stay silent.
    const second = await mountWorker(worker, { host: h })
    await second.request('cci.branch')

    assert.equal(notifications(second).length, seen)
  } finally {
    server.restore()
  }
})

test('notifyOnHold=false suppresses hold notifications', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { notifyOnHold: false } })
    })
    await w.request('cci.branch')

    assert.ok(!notifications(w).some((n) => /approval/i.test(n.title + (n.body ?? ''))))
  } finally {
    server.restore()
  }
})

test('notifyOnFailure=false suppresses failure notifications', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { notifyOnFailure: false } })
    })
    await w.request('cci.branch')

    assert.ok(!notifications(w).some((n) => /fail/i.test(n.title + (n.body ?? ''))))
  } finally {
    server.restore()
  }
})

test('a branch with no open Orca workspace does not notify', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const h = hostAtRepo({
      secrets: { token: 't' },
      results: { 'workspace.readContext': null }
    })
    const w = await mountWorker(worker, { host: h })
    await w.request('cci.branch')

    assert.deepEqual(notifications(w), [])
  } finally {
    server.restore()
  }
})

test('pollIntervalMs is shorter while work is running or held', async () => {
  const active = worker.pollIntervalMs('held', { activePollSeconds: 15, idlePollSeconds: 60 })
  const settled = worker.pollIntervalMs('passed', { activePollSeconds: 15, idlePollSeconds: 60 })

  assert.equal(active, 15_000)
  assert.equal(settled, 60_000)
})

test('a rate limited poll backs off instead of staying at the active interval', async () => {
  const first = worker.backoffMs(15_000)
  const second = worker.backoffMs(first)

  assert.ok(first > 15_000)
  assert.ok(second > first)
  assert.ok(worker.backoffMs(9_000_000) <= 600_000, 'backoff exceeded its ceiling')
})

test('the background loop notifies with no panel request at all', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    // The hidden-panel path: a components panel closes when hidden, so only the worker's own
    // timer can surface a hold. Drive it with a tiny interval rather than waiting a minute.
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { idlePollSeconds: 0.01 } })
    })
    await new Promise((resolve) => setTimeout(resolve, 150))

    assert.ok(notifications(w).length > 0, 'a background poll notified nothing')
  } finally {
    server.restore()
  }
})

test('the chip is published on activate, before any poll', async () => {
  const w = await mountWorker(worker, { host: hostAtRepo() })
  assert.equal(w.host.callsOf('statusBar.update').length, 1)
})

test('a rejecting statusBar.update at activate time still leaves cci.status answerable', async () => {
  const h = host({
    results: {
      'statusBar.update': () => {
        throw hostError('unavailable', 'desktop only')
      }
    }
  })
  const w = await mountWorker(worker, { host: h })

  assert.equal((await w.request('cci.status')).state, 'noToken')
})

test('a rejecting statusBar.update does not stop the background poll loop', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const h = hostAtRepo({
      secrets: { token: 't' },
      settings: { idlePollSeconds: 0.01 },
      results: {
        'statusBar.update': () => {
          throw hostError('unavailable', 'desktop only')
        }
      }
    })
    const w = await mountWorker(worker, { host: h })
    await new Promise((resolve) => setTimeout(resolve, 150))

    const polls = h.callsOf('workspace.readContext').length
    assert.ok(polls > 1, `expected more than one poll tick, got ${polls}`)
  } finally {
    server.restore()
  }
})

test('a successful background poll posts cci.changed so an open dashboard refreshes', async () => {
  const server = serve(PIPELINE_SERVER)
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { idlePollSeconds: 0.01 } })
    })
    await new Promise((resolve) => setTimeout(resolve, 150))

    assert.ok(w.posts.some((p) => p.event === 'cci.changed'), 'expected the poll to post cci.changed')
  } finally {
    server.restore()
  }
})

test('a successful action posts cci.changed for both scopes, so either open surface refreshes', async () => {
  const server = serve({}, 200)
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const result = await w.request('cci.approve', { workflowId: 'wf1', jobId: 'job1' })

    assert.equal(result.ok, true)
    const scopes = w.posts
      .filter((p) => p.event === 'cci.changed')
      .map((p) => (p.payload as { scope: string }).scope)
      .sort()
    assert.deepEqual(scopes, ['branch', 'pipelines'])
  } finally {
    server.restore()
  }
})

test('pipelinesPollMinutes drives a periodic cci.changed post for the dashboard', async () => {
  const w = await mountWorker(worker, { host: host({ settings: { pipelinesPollMinutes: 0.0002 } }) })
  await new Promise((resolve) => setTimeout(resolve, 150))

  const pipelinePosts = w.posts.filter(
    (p) => p.event === 'cci.changed' && (p.payload as { scope?: string } | undefined)?.scope === 'pipelines'
  )
  assert.ok(pipelinePosts.length > 1, `expected more than one dashboard refresh, got ${pipelinePosts.length}`)
})

/** Excludes the failed "tests" workflow so the chip reads warning, not danger. */
const HELD_ONLY_SERVER = (): Record<string, unknown> => {
  const wfAll = fixture('wf.json') as { items: Record<string, unknown>[] }
  return {
    '/workflow/f734e364': { items: (fixture(`jobs_${WEB_WF}.json`) as { items: unknown[] }).items },
    '/workflow/89bdef9d': { items: (fixture(`jobs_${SETUP_WF}.json`) as { items: unknown[] }).items },
    '/workflow': { items: wfAll.items.filter((w) => w.name !== 'tests') },
    '/pipeline?branch': fixture('pipes.json'),
    '/pipeline': fixture('pipes.json')
  }
}

test('a poll that finds holds updates the chip', async () => {
  const server = serve(HELD_ONLY_SERVER())
  try {
    const w = await mountWorker(worker, {
      host: hostAtRepo({ secrets: { token: 't' }, settings: { idlePollSeconds: 0.01 } })
    })
    await new Promise((resolve) => setTimeout(resolve, 150))

    const calls = w.host.callsOf('statusBar.update') as { tone: string; text: string }[]
    assert.ok(calls.length > 1, 'expected a poll-driven chip update after the initial publish')
    const last = calls.at(-1)
    assert.equal(last?.tone, 'warning')
    assert.match(String(last?.text), /3 holds/)
  } finally {
    server.restore()
  }
})

test('losing the project clears the chip rather than holding stale counts', async () => {
  const server = serve(HELD_ONLY_SERVER())
  try {
    // Overall reads "held", so the tick timer uses activePollSeconds, not idlePollSeconds.
    const h = hostAtRepo({
      secrets: { token: 't' },
      settings: { idlePollSeconds: 0.01, activePollSeconds: 0.01 }
    })
    const w = await mountWorker(worker, { host: h })

    await new Promise((resolve) => setTimeout(resolve, 100))
    const beforeLoss = w.host.callsOf('statusBar.update') as { visible: boolean }[]
    assert.ok(beforeLoss.some((c) => c.visible), 'expected a poll to publish visible counts first')

    h.respond('workspace.list', { workspaces: [], truncated: false })
    await new Promise((resolve) => setTimeout(resolve, 100))

    const last = w.host.callsOf('statusBar.update').at(-1) as { visible: boolean }
    assert.equal(last.visible, false)
  } finally {
    server.restore()
  }
})

test('a non-terminal status is not cached, so a running pipeline is rechecked', async () => {
  const running = { items: [{ id: 'w1', name: 'build', status: 'running', created_at: '2026-12-11T09:00:00Z' }] }
  const urls: string[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    urls.push(u)
    if (u.includes('/pipeline?org-slug')) return { status: 200, json: async () => ORG_PAGE(1) }
    return { status: 200, json: async () => running }
  }) as unknown as typeof globalThis.fetch

  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    await w.request('cci.pipelines', { mine: true, repo: null })
    const first = urls.filter((u) => u.includes('/workflow')).length
    await w.request('cci.pipelines', { mine: true, repo: null })

    assert.ok(
      urls.filter((u) => u.includes('/workflow')).length > first,
      'a running pipeline was cached and never rechecked'
    )
  } finally {
    globalThis.fetch = original
  }
})

test('cci.status reports secretsUnavailable before the user types a token', async () => {
  const h = host({ results: { 'secrets.protection': { status: 'unavailable' } } })
  const w = await mountWorker(worker, { host: h })

  assert.equal((await w.request('cci.status')).state, 'secretsUnavailable')
})

test('cci.open writes the dashboard file, shows the workspace, opens it relatively', async () => {
  const folder = mkdtempSync(`${tmpdir()}/cci-dash-`)
  const h = host({
    settings: { dashboardFolder: folder },
    results: {
      'workspace.list': {
        workspaces: [{ id: 'f1', kind: 'folder', path: folder, name: 'x', branch: null, hostId: null }],
        truncated: false
      },
      'workspace.open': { opened: true },
      'editor.open': { opened: true }
    }
  })
  const w = await mountWorker(worker, { host: h, commands: ['cci.open'] })

  await w.command('cci.open')

  assert.deepEqual(h.callsOf('workspace.open')[0], { workspaceId: 'f1' })
  assert.deepEqual(h.callsOf('editor.open')[0], { workspaceId: 'f1', path: DASHBOARD_PATH })
  assert.equal(readFileSync(`${folder}/${DASHBOARD_PATH}`, 'utf8'), '')
})

test('cci.open notifies and opens nothing when the folder is not in Orca', async () => {
  const h = host({
    settings: { dashboardFolder: '/nowhere/not-added' },
    results: { 'workspace.list': { workspaces: [], truncated: false } }
  })
  const w = await mountWorker(worker, { host: h, commands: ['cci.open'] })

  await w.command('cci.open')

  assert.equal(h.callsOf('editor.open').length, 0)
  assert.equal(h.callsOf('workspace.open').length, 0)
  assert.match(String(notifications(w)[0]?.body), /add .* to Orca/i)
})

test('cci.open reports a write failure instead of opening an empty tab', async () => {
  const notAFolder = mkdtempSync(`${tmpdir()}/cci-dash-file-`) + '/blocked'
  writeFileSync(notAFolder, 'not a directory')
  const h = host({
    settings: { dashboardFolder: notAFolder },
    results: {
      'workspace.list': {
        workspaces: [{ id: 'f1', kind: 'folder', path: notAFolder, name: 'x', branch: null, hostId: null }],
        truncated: false
      }
    }
  })
  const w = await mountWorker(worker, { host: h, commands: ['cci.open'] })

  await w.command('cci.open')

  assert.equal(h.callsOf('editor.open').length, 0)
  assert.equal(h.callsOf('workspace.open').length, 0)
  assert.equal(h.callsOf('notifications.show').length, 1)
})

test('a row carries hasHold even when a run or a failure takes the badge', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    if (u.includes('/pipeline?org-slug')) return { status: 200, json: async () => ORG_PAGE(1) }
    if (u.includes('/workflow'))
      return {
        status: 200,
        json: async () => ({
          items: [
            { id: 'w-hold', name: 'deploy_lambda', status: 'on_hold', created_at: '2026-12-11T09:00:00Z' },
            { id: 'w-run', name: 'build', status: 'running', created_at: '2026-12-11T09:00:00Z' }
          ]
        })
      }
    return { status: 200, json: async () => ({ items: [] }) }
  }) as unknown as typeof globalThis.fetch
  try {
    const w = await mountWorker(worker, { host: hostAtRepo({ secrets: { token: 't' } }) })
    const { rows } = await w.request('cci.pipelines', { mine: true, repo: null })
    assert.equal(rows[0].status, 'running', 'the running sibling takes the badge')
    assert.equal(rows[0].hasHold, true, 'the gate is still grantable, so Approvals must find it')
  } finally {
    globalThis.fetch = original
  }
})
