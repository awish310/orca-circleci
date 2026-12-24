import { assert, test } from 'orca/testing'
import { CircleCI, type Fetcher } from './circleci.ts'

type Seen = { url: string; method?: string; body?: string }

function recorder(status = 200) {
  const seen: Seen[] = []
  const fetcher: Fetcher = async (url, init) => {
    seen.push({ url, method: init?.method, body: init?.body })
    return { status, json: async () => ({ workflow_id: 'new-wf' }) }
  }
  return { seen, client: new CircleCI('tok', fetcher) }
}

test('approve posts to /workflow/{id}/approve/{jobId} using the job id', async () => {
  const { seen, client } = recorder()
  await client.approve('wf-1', 'b11f6dd6-1111-2222-3333-444455556666')

  assert.equal(seen[0].method, 'POST')
  assert.ok(
    seen[0].url.endsWith('/workflow/wf-1/approve/b11f6dd6-1111-2222-3333-444455556666'),
    seen[0].url
  )
})

test('approve never puts a job number in the URL', async () => {
  const { seen, client } = recorder()
  await client.approve('wf-1', 'b11f6dd6-1111-2222-3333-444455556666')

  assert.ok(!/\/approve\/\d+$/.test(seen[0].url), `job number used as approval id: ${seen[0].url}`)
})

test('rerun with fromFailed posts from_failed true', async () => {
  const { seen, client } = recorder()
  await client.rerun('wf-1', { fromFailed: true })

  assert.equal(seen[0].method, 'POST')
  assert.deepEqual(JSON.parse(seen[0].body ?? '{}'), { from_failed: true })
})

test('rerun without fromFailed posts from_failed false', async () => {
  const { seen, client } = recorder()
  await client.rerun('wf-1', { fromFailed: false })

  assert.deepEqual(JSON.parse(seen[0].body ?? '{}'), { from_failed: false })
})

test('rerun answers the new workflow id', async () => {
  const { client } = recorder()
  assert.deepEqual(await client.rerun('wf-1', { fromFailed: true }), { workflowId: 'new-wf' })
})

test('cancel posts to /workflow/{id}/cancel', async () => {
  const { seen, client } = recorder()
  await client.cancel('wf-1')

  assert.equal(seen[0].method, 'POST')
  assert.ok(seen[0].url.endsWith('/workflow/wf-1/cancel'), seen[0].url)
})

test('approving an already-approved job raises a typed error, not a crash', async () => {
  const { client } = recorder(400)
  await assert.rejects(
    () => client.approve('wf-1', 'job-1'),
    (error: unknown) => (error as { kind?: string }).kind === 'unknown'
  )
})

test('a write refused by a read-scoped token reads as auth', async () => {
  const { client } = recorder(403)
  await assert.rejects(
    () => client.approve('wf-1', 'job-1'),
    (error: unknown) => (error as { kind?: string }).kind === 'auth'
  )
})
