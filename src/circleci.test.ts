import { assert, test } from 'orca/testing'
import { readFileSync } from 'node:fs'
import { CircleCI, CircleCIError, type Fetcher } from './circleci.ts'

const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8'))

const WEB_WF = 'f734e364-5315-43dc-83c3-20a55fa19831'
const TESTS_WF = 'fdce4e5c-3cc2-4d55-9e11-e99973e5c2ae'

/** Records every URL it is asked for and answers from a table. */
function stub(table: Record<string, unknown>, status = 200) {
  const urls: string[] = []
  const fetcher: Fetcher = async (url) => {
    urls.push(url)
    const key = Object.keys(table).find((k) => url.includes(k))
    return {
      status,
      json: async () => (key ? table[key] : { items: [] })
    }
  }
  return { fetcher, urls }
}

function failing(status: number) {
  const fetcher: Fetcher = async () => ({ status, json: async () => ({ message: 'nope' }) })
  return new CircleCI('tok', fetcher)
}

test('listWorkflows returns setup, tests and the continuation workflow', async () => {
  const { fetcher } = stub({ '/workflow': fixture('wf.json') })
  const workflows = await new CircleCI('tok', fetcher).listWorkflows('pid')

  assert.equal(workflows.length, 3)
  assert.deepEqual(
    workflows.map((w) => w.name),
    ['web', 'tests', 'setup']
  )
  assert.deepEqual(
    workflows.map((w) => w.status),
    ['on_hold', 'failed', 'success']
  )
})

test('listJobs marks approval jobs by type', async () => {
  const { fetcher } = stub({ '/job': fixture(`jobs_${WEB_WF}.json`) })
  const jobs = await new CircleCI('tok', fetcher).listJobs(WEB_WF)

  const alpha = jobs.find((j) => j.name === 'approval-alpha')
  assert.equal(alpha?.type, 'approval')
  assert.equal(alpha?.status, 'on_hold')
})

test('listJobs exposes a held approval job id distinct from its job number', async () => {
  // The approve endpoint takes approval_request_id, which is the job's UUID id — never
  // job_number. A held job carries both, so only the type distinguishes them.
  const { fetcher } = stub({ '/job': fixture(`jobs_${WEB_WF}.json`) })
  const jobs = await new CircleCI('tok', fetcher).listJobs(WEB_WF)
  const alpha = jobs.find((j) => j.name === 'approval-alpha')

  assert.match(alpha?.id ?? '', /^[0-9a-f]{8}-[0-9a-f]{4}-/)
  assert.equal(alpha?.jobNumber, 119589)
  assert.notEqual(String(alpha?.jobNumber), alpha?.id)
})

test('listPipelines percent-encodes a branch containing a slash', async () => {
  const { fetcher, urls } = stub({ '/pipeline': { items: [] } })
  await new CircleCI('tok', fetcher).listPipelines(
    'gh/acme/web-app',
    'refactor/react-native-maps'
  )

  assert.ok(
    urls[0].includes('branch=refactor%2Freact-native-maps'),
    `branch was not encoded: ${urls[0]}`
  )
})

test('listFailedTests returns only result==="failure"', async () => {
  const { fetcher } = stub({ '/tests': fixture('tests.json') })
  const failures = await new CircleCI('tok', fetcher).listFailedTests(
    'gh/acme/web-app',
    119575
  )

  assert.equal(failures.length, 2)
  assert.ok(failures.every((f) => f.classname.length > 0))
})

test('listOrgPipelines sends org-slug and mine=true', async () => {
  const { fetcher, urls } = stub({ '/pipeline': { items: [] } })
  await new CircleCI('tok', fetcher).listOrgPipelines('gh/acme', true)

  assert.ok(urls[0].includes('org-slug=gh%2Facme'), urls[0])
  assert.ok(urls[0].includes('mine=true'), urls[0])
})

test('listOrgPipelines derives repo name from the project slug', async () => {
  const { fetcher } = stub({
    '/pipeline': {
      items: [
        {
          id: 'p1',
          number: 13081,
          project_slug: 'gh/acme/web-app',
          vcs: { branch: 'master' },
          created_at: '2026-12-11T09:00:00Z',
          trigger: { actor: { login: 'awish310' } }
        }
      ]
    }
  })
  const { pipelines } = await new CircleCI('tok', fetcher).listOrgPipelines('gh/acme', true)

  assert.equal(pipelines[0].repo, 'web-app')
  assert.equal(pipelines[0].slug, 'gh/acme/web-app')
})

test('getPipeline returns one pipeline by id', async () => {
  const { fetcher } = stub({
    '/pipeline/': {
      id: 'pid',
      number: 13081,
      state: 'created',
      vcs: { branch: 'master' },
      created_at: '2026-12-11T09:00:00Z'
    }
  })
  const pipeline = await new CircleCI('tok', fetcher).getPipeline('pid')

  assert.equal(pipeline.number, 13081)
  assert.equal(pipeline.branch, 'master')
})

test('a 401 raises CircleCIError with kind "auth"', async () => {
  await assert.rejects(
    () => failing(401).listWorkflows('pid'),
    (error: unknown) => error instanceof CircleCIError && error.kind === 'auth'
  )
})

test('a 404 raises CircleCIError with kind "notFound"', async () => {
  await assert.rejects(
    () => failing(404).listWorkflows('pid'),
    (error: unknown) => error instanceof CircleCIError && error.kind === 'notFound'
  )
})

test('a 429 raises CircleCIError with kind "rateLimited"', async () => {
  await assert.rejects(
    () => failing(429).listWorkflows('pid'),
    (error: unknown) => error instanceof CircleCIError && error.kind === 'rateLimited'
  )
})

test('every request carries the Circle-Token header', async () => {
  const seen: Record<string, string>[] = []
  const fetcher: Fetcher = async (_url, init) => {
    seen.push(init?.headers ?? {})
    return { status: 200, json: async () => ({ items: [] }) }
  }
  await new CircleCI('secret-token', fetcher).listWorkflows('pid')

  assert.equal(seen[0]['Circle-Token'], 'secret-token')
})
