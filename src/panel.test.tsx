import { assert, mount, mockHost, test } from 'orca/testing'
import * as panel from './panel.tsx'
import type { BranchView } from './model.ts'

const CAPABILITIES = ['secrets:own', 'workspace:read', 'storage:own', 'settings:own', 'notifications:show']


/** Everything the panel actually drew, as one searchable blob. */
const text = (p: { tree(): unknown }): string => JSON.stringify(p.tree())

const view: BranchView = {
  pipelineNumber: 13081,
  overall: 'failed',
  workflows: [
    {
      id: 'w-web',
      name: 'web',
      status: 'on_hold',
      collapsedByDefault: false,
      jobs: [
        { id: 'j1', name: 'approval-alpha', status: 'on_hold', type: 'approval', jobNumber: 119589, durationMs: null, presentation: 'held' },
        { id: 'j2', name: 'build', status: 'success', type: 'build', jobNumber: 119570, durationMs: 364000, presentation: 'passed' },
        { id: 'j3', name: 'deploy-alpha', status: 'blocked', type: 'build', jobNumber: 119590, durationMs: null, presentation: 'waiting' }
      ],
      heldJobs: [
        { id: 'j1', name: 'approval-alpha', status: 'on_hold', type: 'approval', jobNumber: 119589, durationMs: null, presentation: 'held' }
      ]
    },
    {
      id: 'w-tests',
      name: 'tests',
      status: 'failed',
      collapsedByDefault: false,
      jobs: [
        { id: 'j4', name: 'e2e-tests', status: 'failed', type: 'build', jobNumber: 119575, durationMs: 2292000, presentation: 'failed' }
      ],
      heldJobs: []
    },
    {
      id: 'w-setup',
      name: 'setup',
      status: 'success',
      collapsedByDefault: true,
      jobs: [
        { id: 'j5', name: 'path-filtering/filter', status: 'success', type: 'build', jobNumber: 119560, durationMs: 21000, presentation: 'passed' }
      ],
      heldJobs: []
    }
  ]
}

/** Mounts and waits for the async setup() refresh to land. */
async function show(host: ReturnType<typeof mockHost>) {
  const p = await mount(panel, { host })
  await p.settled()
  return p
}

/** A host whose plugin.request answers come from a table. */
function panelHost(requests: Record<string, unknown>) {
  return mockHost({ capabilities: CAPABILITIES, requests: requests as never })
}

const ready = (overrides: Record<string, unknown> = {}) =>
  panelHost({
    'cci.status': { state: 'ready' },
    'cci.branch': { repo: 'web-app', branch: 'master', view, checkedAt: Date.now() },
    ...overrides
  })

test('with no token the panel shows the setup card and a password input', async () => {
  const p = await show(panelHost({ 'cci.status': { state: 'noToken' } }))

  assert.ok(p.find({ component: 'Input' }), 'no token input drawn')
  assert.match(text(p), /connect/i)
})

test('typing a token calls cci.setToken', async () => {
  const calls: unknown[] = []
  const host = panelHost({
    'cci.status': { state: 'noToken' },
    'cci.setToken': (input: unknown) => {
      calls.push(input)
      return { ok: true }
    }
  })
  const p = await mount(panel, { host })

  await p.type({ component: 'Input' }, 'CCIPAT_abc')
  await p.press({ text: 'Save token' })

  assert.deepEqual(calls, [{ token: 'CCIPAT_abc' }])
})

test('secretsUnavailable shows a Callout explaining the token cannot be stored', async () => {
  const p = await show(panelHost({ 'cci.status': { state: 'secretsUnavailable' } }))

  assert.ok(p.find({ component: 'Callout' }), 'no callout drawn')
  assert.match(text(p), /store/i)
})

test('a ready branch view lists each workflow with its status', async () => {
  const p = await show(ready())
  const summary = text(p)

  assert.match(summary, /web/)
  assert.match(summary, /tests/)
  assert.match(summary, /setup/)
})

test('a pipelines-scoped cci.changed leaves the branch view alone; a branch-scoped one refreshes it', async () => {
  let branchCalls = 0
  const p = await show(
    ready({
      'cci.branch': () => {
        branchCalls++
        return { repo: 'web-app', branch: 'master', view, checkedAt: Date.now() }
      }
    })
  )
  branchCalls = 0

  await p.post('cci.changed', { scope: 'pipelines' })
  assert.equal(branchCalls, 0, 'a pipelines-scoped post is the dashboard\'s cadence, not the sidebar\'s')

  await p.post('cci.changed', { scope: 'branch' })
  assert.equal(branchCalls, 1, 'a branch-scoped post must refresh the sidebar')
})

test('the setup workflow renders collapsed', async () => {
  const p = await show(ready())

  const collapsibles = p.findAll({ component: 'Collapsible' })
  const setup = collapsibles.find((c) => String(c.props.title).includes('setup'))
  assert.equal(setup?.props.defaultOpen, false)
})

test('a blocked job is not labelled as a failure', async () => {
  const p = await show(ready())
  const tree = JSON.stringify(p.tree())

  assert.ok(tree.includes('deploy-alpha'))
  assert.ok(!/deploy-alpha[^}]*[Ff]ailed/.test(tree), 'blocked job read as failed')
})

test('a branch with no pipelines shows an EmptyState, not an error', async () => {
  const p = await mount(panel, {
    host: ready({
      'cci.branch': { repo: 'web-app', branch: 'master', view: null, checkedAt: Date.now() }
    })
  })

  assert.ok(p.find({ component: 'EmptyState' }), 'no empty state drawn')
  assert.doesNotMatch(text(p), /error|failed to/i)
})

test('no focused workspace shows an EmptyState naming the cause', async () => {
  const p = await show(panelHost({ 'cci.status': { state: 'noWorkspace' } }))

  assert.ok(p.find({ component: 'EmptyState' }))
  assert.match(text(p), /workspace/i)
})

test('an auth error tells the user the token is invalid, distinct from notFound', async () => {
  const authPanel = await mount(panel, {
    host: ready({
      'cci.branch': {
        repo: 'web-app',
        branch: 'master',
        view: null,
        error: { kind: 'auth', message: 'CircleCI 401' },
        checkedAt: Date.now()
      }
    })
  })
  const authText = text(authPanel)

  const missingPanel = await mount(panel, {
    host: ready({
      'cci.branch': {
        repo: 'web-app',
        branch: 'master',
        view: null,
        error: { kind: 'notFound', message: 'CircleCI 404' },
        checkedAt: Date.now()
      }
    })
  })

  assert.match(authText, /token/i)
  assert.notEqual(authText, text(missingPanel))
})

test('no host call is made for shell.openExternal on load', async () => {
  const p = await show(ready())

  assert.deepEqual(p.refusals, [])
  assert.equal(p.host.callsOf('shell.openExternal').length, 0)
})

test('pressing a job row opens its CircleCI URL via shell.openExternal', async () => {
  const p = await show(ready())

  await p.press({ text: 'e2e-tests' })

  const opened = p.host.callsOf('shell.openExternal')
  assert.equal(opened.length, 1)
  assert.match(
    String((opened[0] as { url: string }).url),
    /app\.circleci\.com\/pipelines\/gh\/acme\/web-app\/13081\/workflows\/w-tests\/jobs\/119575/
  )
})

test('a held approval job links to its workflow, having no job page of its own', async () => {
  const p = await show(ready())

  await p.press({ text: 'approval-alpha' })

  const url = String((p.host.callsOf('shell.openExternal')[0] as { url: string }).url)
  assert.match(url, /workflows\/w-web$/)
})

test('pressing Approve shows a confirmation and does not call the worker yet', async () => {
  const calls: unknown[] = []
  const p = await show(
    ready({
      'cci.approve': (input: unknown) => {
        calls.push(input)
        return { ok: true }
      }
    })
  )

  await p.press({ text: 'Approve' })

  assert.deepEqual(calls, [])
  // JSX splits interpolated text into separate children: ["Approve ","approval-alpha","?"]
  assert.match(text(p), /"Approve ","approval-alpha","\?"/)
  assert.ok(p.find({ text: 'Confirm' }), 'no confirm control')
})

test('confirming calls cci.approve exactly once with the job id', async () => {
  const calls: unknown[] = []
  const p = await show(
    ready({
      'cci.approve': (input: unknown) => {
        calls.push(input)
        return { ok: true }
      }
    })
  )

  await p.press({ text: 'Approve' })
  await p.press({ text: 'Confirm' })

  assert.deepEqual(calls, [{ workflowId: 'w-web', jobId: 'j1' }])
})

test('cancelling the confirmation calls nothing', async () => {
  const calls: unknown[] = []
  const p = await show(
    ready({
      'cci.approve': (input: unknown) => {
        calls.push(input)
        return { ok: true }
      }
    })
  )

  await p.press({ text: 'Approve' })
  await p.press({ text: 'Cancel' })

  assert.deepEqual(calls, [])
  assert.equal(p.find({ text: 'Confirm' }), null)
})

test('every held job confirms, including a dev hold', async () => {
  const p = await show(ready())

  // The spec chose always-confirm over a prod-only guard; nothing may approve on one press.
  assert.ok(p.find({ text: 'Approve' }), 'no approve control for a held job')
  await p.press({ text: 'Approve' })
  assert.ok(p.find({ text: 'Confirm' }), 'no confirm step for a dev hold')
})

test('expanding a failed job lists the failed test names', async () => {
  const p = await show(
    ready({
      'cci.failures': {
        tests: [
          { classname: 'activation-paused-tracker.spec.ts', name: 'sends the customer to Settings', message: '' }
        ],
        truncated: false
      }
    })
  )

  await p.press({ text: 'Why' })

  assert.match(text(p), /activation-paused-tracker\.spec\.ts/)
})

test('a failure whose message was only attachment pointers shows no message body', async () => {
  const p = await show(
    ready({
      'cci.failures': {
        tests: [{ classname: 'a.spec.ts', name: 'case', message: '' }],
        truncated: false
      }
    })
  )

  await p.press({ text: 'Why' })

  assert.ok(!text(p).includes('[[ATTACHMENT'))
})

test('only failed jobs offer the failure expander', async () => {
  const p = await show(ready())

  const whys = p.findAll({ text: 'Why' })
  assert.equal(whys.length, 1, 'expander shown on a job that did not fail')
})

test('the panel is a single branch view with no tab bar', async () => {
  const p = await show(ready())

  assert.match(text(p), /web-app/)
  assert.equal(p.findAll({ type: 'Tabs' }).length, 0)
})
