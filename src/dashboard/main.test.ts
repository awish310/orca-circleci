import { assert, mockEditorHost, test } from 'orca/testing'
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { BranchView } from '../model.ts'
import '../protocol.ts'
import type { PluginBridge } from './main.ts'
import { AUTO_FILL_LIMIT, atBottom, start } from './main.ts'

// `mockEditorHost` only answers document calls (it says so itself: unknown method for anything
// else) and `orca.plugin` is frozen, so `start` takes its worker bridge as a parameter instead.
type RequestLog = { name: string; input: unknown }[]

function stubPlugin(responses: {
  [K in keyof PluginRequests]?: PluginRequestOutput<K> | ((input: PluginRequestInput<K>) => PluginRequestOutput<K>)
}): { bridge: PluginBridge; calls: RequestLog; emit: (event: string, payload: unknown) => void } {
  const calls: RequestLog = []
  const handlers = new Map<string, ((payload: unknown) => void)[]>()
  const bridge = {
    request: (async (name: string, input?: unknown) => {
      calls.push({ name, input })
      const entry = (responses as Record<string, unknown>)[name]
      if (entry === undefined) throw new Error(`no stub response for ${name}`)
      return typeof entry === 'function' ? (entry as (i: unknown) => unknown)(input) : entry
    }) as PluginBridge['request'],
    on: ((event: string, handler: (payload: unknown) => void) => {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
      return { dispose: () => {} }
    }) as PluginBridge['on']
  }
  return { bridge, calls, emit: (event, payload) => { for (const h of handlers.get(event) ?? []) h(payload) } }
}

// Plain Node has no `document`; a custom editor's frame is the only place that needs one, so this
// gives toDom()/main.ts just enough of it to render into and query back out.
class FakeElement {
  readonly tagName: string
  // The frame's own document scrolls, so the root element carries the metrics `atBottom` reads.
  // All zero means "nothing laid out", which is what every test that ignores scrolling wants.
  scrollTop = 0
  clientHeight = 0
  scrollHeight = 0
  readonly style = { setProperty: () => {} }
  private plainValue = ''
  // A real <select> only accepts a `.value` assignment that matches a current <option>; null
  // means "no match yet", which reads back as the first option — the browser's own fallback,
  // and exactly what exposes toDom() applying `value` before vs. after appending <option>s.
  private selectedValue: string | null = null
  private attrs = new Map<string, string>()
  private listeners = new Map<string, (() => void)[]>()
  children: (FakeElement | string)[] = []
  constructor(tag: string) {
    this.tagName = tag.toUpperCase()
  }
  get value(): string {
    if (this.tagName !== 'SELECT') return this.plainValue
    const options = this.optionValues()
    if (this.selectedValue !== null && options.includes(this.selectedValue)) return this.selectedValue
    return options[0] ?? ''
  }
  set value(next: string) {
    if (this.tagName !== 'SELECT') {
      this.plainValue = next
      return
    }
    this.selectedValue = this.optionValues().includes(next) ? next : null
  }
  private optionValues(): string[] {
    // An <option>'s value is set as an IDL property too (`toDom`'s `value` branch), not an
    // attribute, so this reads the same way a real DOM's `HTMLOptionElement.value` would.
    return this.children
      .filter((c): c is FakeElement => typeof c !== 'string' && c.tagName === 'OPTION')
      .map((o) => o.value)
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value)
  }
  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null
  }
  addEventListener(type: string, handler: () => void): void {
    const list = this.listeners.get(type) ?? []
    list.push(handler)
    this.listeners.set(type, list)
  }
  append(...nodes: (FakeElement | string)[]): void {
    this.children.push(...nodes)
  }
  replaceChildren(...nodes: (FakeElement | string)[]): void {
    this.children = nodes
  }
  fire(type: string): void {
    for (const fn of this.listeners.get(type) ?? []) fn()
  }
  click(): void {
    this.fire('click')
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('')
  }
  set textContent(value: string) {
    this.children = [value]
  }
  querySelectorAll(selector: string): FakeElement[] {
    const match = parseSelector(selector)
    const found: FakeElement[] = []
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (typeof child === 'string') continue
        if (match(child)) found.push(child)
        walk(child)
      }
    }
    walk(this)
    return found
  }
  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null
  }
}

function parseSelector(selector: string): (el: FakeElement) => boolean {
  const parsed = /^\[([a-zA-Z0-9-]+)(?:="([^"]*)")?\]$/.exec(selector)
  if (!parsed) throw new Error(`unsupported test selector: ${selector}`)
  const [, name, value] = parsed
  return (el) => {
    const actual = el.getAttribute(name)
    return actual !== null && (value === undefined || actual === value)
  }
}

function installFakeDom(): FakeElement {
  const body = new FakeElement('body')
  const head = new FakeElement('head')
  const documentElement = new FakeElement('html')
  const listeners = new Map<string, (() => void)[]>()
  const fakeDocument = {
    head,
    body,
    documentElement,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: (type: string, handler: () => void) => {
      listeners.set(type, [...(listeners.get(type) ?? []), handler])
    }
  }
  ;(globalThis as unknown as { document: typeof fakeDocument }).document = fakeDocument
  ;(globalThis as unknown as { __fireScroll: () => void }).__fireScroll = () => {
    for (const fn of listeners.get('scroll') ?? []) fn()
  }
  return body
}

/** Puts the page somewhere scrollable: tall content, a short viewport, parked at the top. */
function layout(scrollTop: number, clientHeight = 800, scrollHeight = 3000): void {
  const root = (globalThis as unknown as { document: { documentElement: FakeElement } }).document
    .documentElement
  root.scrollTop = scrollTop
  root.clientHeight = clientHeight
  root.scrollHeight = scrollHeight
}

function scrollTo(scrollTop: number, clientHeight?: number, scrollHeight?: number): void {
  layout(scrollTop, clientHeight, scrollHeight)
  ;(globalThis as unknown as { __fireScroll: () => void }).__fireScroll()
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function row(
  pipelineId: string,
  slug: string,
  createdAt = 0
): PluginRequestOutput<'cci.pipelines'>['rows'][number] {
  return {
    pipelineId,
    number: 1,
    slug,
    repo: slug.split('/')[2]!,
    branch: 'master',
    createdAt,
    triggeredBy: 'awish310',
    status: 'failed',
    hasHold: false
  }
}

/** Page one, then page two, then nothing — the shape every pagination test below wants. */
function paged(): PluginRequestOutput<'cci.pipelines'> | ((i: { cursor?: string }) => PluginRequestOutput<'cci.pipelines'>) {
  return (input) =>
    input.cursor === undefined
      ? { rows: [row('p1', 'gh/acme/nova-orm', 300)], repos: ['nova-orm'], nextCursor: 'page-2', checkedAt: 0 }
      : { rows: [row('p2', 'gh/acme/web-app', 200)], repos: ['web-app'], nextCursor: null, checkedAt: 0 }
}

const branchView: BranchView = {
  pipelineNumber: 5,
  overall: 'held',
  workflows: [
    {
      id: 'wf1',
      name: 'tests',
      status: 'failed',
      collapsedByDefault: false,
      jobs: [
        {
          id: 'job-failed',
          name: 'e2e',
          status: 'failed',
          type: 'build',
          jobNumber: 42,
          durationMs: 1000,
          presentation: 'failed'
        },
        {
          id: 'job-approval',
          name: 'deploy-approval',
          status: 'on_hold',
          type: 'approval',
          jobNumber: null,
          durationMs: null,
          presentation: 'held'
        }
      ],
      heldJobs: []
    }
  ]
}

test('first paint asks the worker for pipelines', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  const stub = stubPlugin({ 'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: 0 } })
  await start(stub.bridge)
  assert.ok(stub.calls.some((r) => r.name === 'cci.pipelines'))
  host.dispose()
})

test('an auth error reaches every row rather than an empty list', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [],
      repos: [],
      nextCursor: null,
      checkedAt: 0,
      error: { kind: 'auth', message: 'nope' }
    }
  })
  await start(stub.bridge)
  assert.match(body.textContent, /rejected the token/i)
  assert.doesNotMatch(body.textContent, /No pipelines listed/)
  host.dispose()
})

test('a rejected request still shows an error, not a silently empty table', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': () => {
      throw new Error('socket hang up')
    }
  })
  await start(stub.bridge)
  assert.match(body.textContent, /could not reach the circleci worker/i)
  host.dispose()
})

test('cci.changed still triggers a reload even after the first fetch failed', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  let shouldFail = true
  const stub = stubPlugin({
    'cci.pipelines': () => {
      if (shouldFail) {
        shouldFail = false
        throw new Error('timeout')
      }
      return { rows: [], repos: [], nextCursor: null, checkedAt: 0 }
    }
  })
  await start(stub.bridge)
  stub.emit('cci.changed', { scope: 'pipelines' })
  await settle()
  assert.equal(stub.calls.filter((r) => r.name === 'cci.pipelines').length, 2)
  host.dispose()
})

test('with no argument, start() reaches the real orca.plugin, not just an injected one', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  const stub = stubPlugin({ 'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: 0 } })
  const real = orca
  ;(globalThis as unknown as { orca: typeof orca }).orca = { ...real, plugin: stub.bridge }
  try {
    await start()
    assert.ok(stub.calls.some((r) => r.name === 'cci.pipelines'))
  } finally {
    ;(globalThis as unknown as { orca: typeof orca }).orca = real
    host.dispose()
  }
})

test("picking a repo keeps the select showing it, even after the refetch re-renders", async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm', 'other-app'],
      nextCursor: null,
      checkedAt: 0
    }
  })
  await start(stub.bridge)
  const select = body.querySelector('[data-repo-select]')!
  select.value = 'nova-orm'
  select.fire('change')
  await settle()
  const selectAfter = body.querySelector('[data-repo-select]')!
  assert.equal(selectAfter.value, 'nova-orm')
  host.dispose()
})

test('picking Mine asks the worker, not the current rows', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: 0 }
  })
  await start(stub.bridge)
  body.querySelector('[data-filter="mine"]')!.click()
  await settle()
  const mineCalls = stub.calls.filter((r) => r.name === 'cci.pipelines')
  assert.equal(mineCalls.length, 2)
  assert.deepEqual(mineCalls[1]!.input, { mine: true, repo: null })
  host.dispose()
})

test("expanding a row asks for that pipeline with its own slug", async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()
  const sent = stub.calls.find((r) => r.name === 'cci.pipeline')
  assert.deepEqual(sent!.input, { pipelineId: 'p1', slug: 'gh/acme/nova-orm' })
  host.dispose()
})

test('atBottom fires near the end, but never on a page with no scrollbar', () => {
  assert.equal(atBottom({ scrollTop: 0, clientHeight: 800, scrollHeight: 2000 }), false)
  assert.equal(atBottom({ scrollTop: 1100, clientHeight: 800, scrollHeight: 2000 }), true)
  // Nothing to scroll means no gesture to read. Were this true, a filter showing two rows would
  // page the whole org in by itself, unprompted and unbounded — that is what the button is for.
  assert.equal(atBottom({ scrollTop: 0, clientHeight: 800, scrollHeight: 400 }), false)
})

test('nothing is clickable to page — scrolling is the only way to reach the next page', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  assert.equal(body.querySelector('[data-load-more]'), null)
  host.dispose()
})

test('scrolling to the end fetches the next page and appends it', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  assert.equal(stub.calls.filter((c) => c.name === 'cci.pipelines').length, 1, 'parked at the top, nothing more')

  scrollTo(2200)
  await settle()
  assert.deepEqual(
    stub.calls.filter((c) => c.name === 'cci.pipelines').map((c) => (c.input as { cursor?: string }).cursor),
    [undefined, 'page-2']
  )
  assert.ok(body.querySelector('[data-row="p1"]'), 'page one must stay')
  assert.ok(body.querySelector('[data-row="p2"]'), 'page two must be appended, not swapped in')
  host.dispose()
})

test('scrolling past the end again asks for nothing — the list is exhausted', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  scrollTo(2200)
  await settle()
  const after = stub.calls.length
  scrollTo(2250)
  await settle()
  assert.equal(stub.calls.length, after)
  host.dispose()
})

test('a short page with more to come fills itself, since there is nothing to scroll yet', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  // Content shorter than the viewport: no scrollbar exists, so no scroll gesture can ever come.
  layout(0, 800, 400)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  await settle()
  assert.ok(body.querySelector('[data-row="p2"]'), 'page two must arrive unprompted')
  host.dispose()
})

test('self-filling stops at a budget rather than walking the whole org', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  layout(0, 800, 400)
  // Every page offers another, and nothing ever fills the viewport — the runaway case.
  const stub = stubPlugin({
    'cci.pipelines': (input) => ({
      rows: [row(`p-${(input as { cursor?: string }).cursor ?? 'first'}`, 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: `after-${(input as { cursor?: string }).cursor ?? 'first'}`,
      checkedAt: 0
    })
  })
  await start(stub.bridge)
  await settle()
  await settle()
  const pages = stub.calls.filter((c) => c.name === 'cci.pipelines').length
  assert.ok(pages > 1, 'it must try to fill at all')
  assert.ok(pages <= 1 + AUTO_FILL_LIMIT, `stopped after ${pages} pages, budget is ${AUTO_FILL_LIMIT}`)
  host.dispose()
})

test('a poll refresh keeps the pages already paged in', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  scrollTo(2200)
  await settle()
  stub.emit('cci.changed', { scope: 'pipelines' })
  await settle()
  // The refresh only ever refetches page one; swapping its rows in wholesale would yank page
  // two out from under a reader mid-scroll.
  assert.ok(body.querySelector('[data-row="p2"]'), 'page two must survive a refresh')
  assert.ok(body.querySelector('[data-row="p1"]'))
  host.dispose()
})

test('a new query throws the extra pages away rather than mixing two result sets', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  scrollTo(2200)
  await settle()
  body.querySelector('[data-filter="mine"]')!.click()
  await settle()
  assert.equal(body.querySelector('[data-row="p2"]'), null, "the old query's pages must not survive")
  // And pagination must re-open from the top: scrolling down again fetches page two afresh.
  scrollTo(2200)
  await settle()
  assert.ok(body.querySelector('[data-row="p2"]'))
  host.dispose()
})

test('Expand all opens every listed row, one request each', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm'), row('p2', 'gh/acme/web-app')],
      repos: ['nova-orm', 'web-app'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView }
  })
  await start(stub.bridge)
  body.querySelector('[data-expand-all]')!.click()
  await settle()
  assert.deepEqual(
    stub.calls.filter((r) => r.name === 'cci.pipeline').map((r) => (r.input as { pipelineId: string }).pipelineId),
    ['p1', 'p2']
  )
  assert.ok(body.querySelector('[data-expanded="p1"]'), 'p1 must be open')
  assert.ok(body.querySelector('[data-expanded="p2"]'), 'p2 must be open')
  host.dispose()
})

test('one unreadable pipeline does not keep the rest of Expand all shut', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm'), row('p2', 'gh/acme/web-app')],
      repos: ['nova-orm', 'web-app'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': (input) => {
      if (input.pipelineId === 'p1') throw new Error('socket hang up')
      return { repo: 'web-app', branch: 'master', view: branchView }
    }
  })
  await start(stub.bridge)
  body.querySelector('[data-expand-all]')!.click()
  await settle()
  assert.equal(body.querySelector('[data-expanded="p1"]'), null)
  assert.ok(body.querySelector('[data-expanded="p2"]'), 'p2 must open despite p1 failing')
  assert.match(body.textContent, /could not reach the circleci worker/i)
  host.dispose()
})

test('Collapse all shuts every open row without asking the worker again', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm'), row('p2', 'gh/acme/web-app')],
      repos: ['nova-orm', 'web-app'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView }
  })
  await start(stub.bridge)
  body.querySelector('[data-expand-all]')!.click()
  await settle()
  const before = stub.calls.length
  body.querySelector('[data-collapse-all]')!.click()
  await settle()
  assert.equal(body.querySelector('[data-expanded="p1"]'), null)
  assert.equal(body.querySelector('[data-expanded="p2"]'), null)
  assert.equal(stub.calls.length, before, 'shutting a row is local — it must cost no requests')
  host.dispose()
})

test("Why asks for failures with the row's slug, not some other repo", async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.failures': { tests: [], truncated: false }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()
  body.querySelector('[data-why="job-failed"]')!.click()
  await settle()
  const sent = stub.calls.find((r) => r.name === 'cci.failures')
  assert.deepEqual(sent!.input, { slug: 'gh/acme/nova-orm', jobNumber: 42 })
  host.dispose()
})

test('approving asks for confirmation before it reaches the worker, state included', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.approve': { ok: true }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-approve="job-approval"]')!.click()
  assert.equal(stub.calls.some((r) => r.name === 'cci.approve'), false)
  assert.ok(body.querySelector('[data-confirm="job-approval"]'), 'arming must re-render a Confirm control')

  body.querySelector('[data-confirm="job-approval"]')!.click()
  await settle()
  const sent = stub.calls.find((r) => r.name === 'cci.approve')
  assert.deepEqual(sent!.input, { workflowId: 'wf1', jobId: 'job-approval' })
  host.dispose()
})

test('Confirm is cleared immediately on approve, not left live through the refresh round trip', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  let resolveApprove!: (v: { ok: boolean }) => void
  const pending = new Promise<{ ok: boolean }>((resolve) => {
    resolveApprove = resolve
  })
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.approve': (() => pending) as unknown as PluginRequestOutput<'cci.approve'>
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-approve="job-approval"]')!.click()
  body.querySelector('[data-confirm="job-approval"]')!.click()

  assert.equal(
    body.querySelector('[data-confirm="job-approval"]'),
    null,
    'Confirm must disappear the instant it is pressed, not stay live during the request'
  )
  resolveApprove({ ok: true })
  await settle()
  host.dispose()
})

test('a second Confirm click while the approve request is in flight does not re-POST', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  let resolveApprove!: (v: { ok: boolean }) => void
  const pending = new Promise<{ ok: boolean }>((resolve) => {
    resolveApprove = resolve
  })
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.approve': (() => pending) as unknown as PluginRequestOutput<'cci.approve'>
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-approve="job-approval"]')!.click()
  const confirm = body.querySelector('[data-confirm="job-approval"]')!
  // Two clicks on the same (now-detached) control, exactly what a double-click dispatches before
  // the re-render can remove it from the live tree.
  confirm.click()
  confirm.click()
  await settle()
  resolveApprove({ ok: true })
  await settle()

  assert.equal(stub.calls.filter((r) => r.name === 'cci.approve').length, 1)
  host.dispose()
})

test('a second Rerun click while the first request is in flight only fires once', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  let resolveRerun!: (v: { ok: boolean }) => void
  const pending = new Promise<{ ok: boolean }>((resolve) => {
    resolveRerun = resolve
  })
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.rerun': (() => pending) as unknown as PluginRequestOutput<'cci.rerun'>
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  const rerun = body.querySelector('[data-rerun="wf1"]')!
  rerun.click()
  rerun.click()
  await settle()
  resolveRerun({ ok: true })
  await settle()

  assert.equal(stub.calls.filter((r) => r.name === 'cci.rerun').length, 1)
  host.dispose()
})

test('a second Cancel click while the first request is in flight only fires once', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const runningView: BranchView = {
    ...branchView,
    workflows: [{ ...branchView.workflows[0]!, id: 'wf-running', status: 'running' }]
  }
  let resolveCancel!: (v: { ok: boolean }) => void
  const pending = new Promise<{ ok: boolean }>((resolve) => {
    resolveCancel = resolve
  })
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: runningView },
    'cci.cancel': (() => pending) as unknown as PluginRequestOutput<'cci.cancel'>
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  const cancel = body.querySelector('[data-cancel="wf-running"]')!
  cancel.click()
  cancel.click()
  await settle()
  resolveCancel({ ok: true })
  await settle()

  assert.equal(stub.calls.filter((r) => r.name === 'cci.cancel').length, 1)
  host.dispose()
})

test('approving does not re-fetch the dashboard itself; only a pipelines-scoped cci.changed does', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.approve': { ok: true }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-approve="job-approval"]')!.click()
  body.querySelector('[data-confirm="job-approval"]')!.click()
  await settle()

  const afterApprove = stub.calls.filter((r) => r.name === 'cci.pipelines').length
  assert.equal(afterApprove, 1, 'approve must not trigger its own refetch; cci.changed carries it')

  stub.emit('cci.changed', { scope: 'branch' })
  await settle()
  const afterBranch = stub.calls.filter((r) => r.name === 'cci.pipelines').length
  assert.equal(afterBranch, 1, 'a branch-scoped post is the sidebar panel\'s cadence, not the dashboard\'s')

  stub.emit('cci.changed', { scope: 'pipelines' })
  await settle()
  const afterPipelines = stub.calls.filter((r) => r.name === 'cci.pipelines').length
  assert.equal(afterPipelines, 2, 'a pipelines-scoped post must refresh the dashboard')
  host.dispose()
})

test('a failed rerun shows an error above the table without hiding the pipeline rows', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.rerun': { ok: false, error: { kind: 'unknown', message: 'nope' } }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-rerun="wf1"]')!.click()
  await settle()

  assert.match(body.textContent, /nope/)
  assert.ok(body.querySelector('[data-row="p1"]'), 'the pipeline table must stay visible after an action error')
  host.dispose()
})

test('a successful action clears a stale action-error banner, not just a successful refetch', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  let rerunShouldFail = true
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView },
    'cci.rerun': () =>
      rerunShouldFail ? { ok: false, error: { kind: 'unknown', message: 'nope' } } : { ok: true }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()

  body.querySelector('[data-rerun="wf1"]')!.click()
  await settle()
  assert.match(body.textContent, /nope/)

  rerunShouldFail = false
  body.querySelector('[data-rerun="wf1"]')!.click()
  await settle()
  assert.doesNotMatch(body.textContent, /nope/, 'a successful rerun must clear the stale banner')
  host.dispose()
})

test('the toolbar shows when the dashboard last checked for data', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: Date.now() }
  })
  await start(stub.bridge)
  assert.match(body.textContent, /checked/i)
  host.dispose()
})

test('Refresh rechecks on demand, and brings any open row with it', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const stub = stubPlugin({
    'cci.pipelines': {
      rows: [row('p1', 'gh/acme/nova-orm')],
      repos: ['nova-orm'],
      nextCursor: null,
      checkedAt: 0
    },
    'cci.pipeline': { repo: 'nova-orm', branch: 'master', view: branchView }
  })
  await start(stub.bridge)
  body.querySelector('[data-toggle="p1"]')!.click()
  await settle()
  const before = stub.calls.filter((r) => r.name === 'cci.pipeline').length

  body.querySelector('[data-refresh]')!.click()
  await settle()

  assert.equal(stub.calls.filter((r) => r.name === 'cci.pipelines').length, 2)
  // An open row's jobs are the stalest thing on screen; a recheck that left them alone would
  // refresh the one part the reader is not looking at.
  assert.equal(stub.calls.filter((r) => r.name === 'cci.pipeline').length, before + 1)
  host.dispose()
})

test('Refresh keeps the pages already paged in rather than yanking them', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  layout(0)
  const stub = stubPlugin({ 'cci.pipelines': paged() })
  await start(stub.bridge)
  scrollTo(2200)
  await settle()

  body.querySelector('[data-refresh]')!.click()
  await settle()

  assert.ok(body.querySelector('[data-row="p2"]'), 'page two must survive a manual recheck')
  assert.ok(body.querySelector('[data-row="p1"]'))
  host.dispose()
})

test('a second Refresh click while the first is in flight does not fetch twice', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  const body = installFakeDom()
  const page: PluginRequestOutput<'cci.pipelines'> = {
    rows: [row('p1', 'gh/acme/nova-orm')],
    repos: ['nova-orm'],
    nextCursor: null,
    checkedAt: 0
  }
  let resolveRefresh!: (v: PluginRequestOutput<'cci.pipelines'>) => void
  const pending = new Promise<PluginRequestOutput<'cci.pipelines'>>((resolve) => {
    resolveRefresh = resolve
  })
  let served = 0
  const stub = stubPlugin({
    'cci.pipelines': (() => (served++ === 0 ? page : pending)) as unknown as PluginRequestOutput<'cci.pipelines'>
  })
  await start(stub.bridge)

  const refresh = body.querySelector('[data-refresh]')!
  refresh.click()
  refresh.click()
  await settle()
  resolveRefresh(page)
  await settle()

  assert.equal(stub.calls.filter((r) => r.name === 'cci.pipelines').length, 2, 'one load, one recheck')
  host.dispose()
})

test('the document is never edited', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  const stub = stubPlugin({ 'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: 0 } })
  await start(stub.bridge)
  await host.flush()
  assert.deepEqual(host.edits, [])
  host.dispose()
})

test('cci.changed triggers a reload', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  installFakeDom()
  const stub = stubPlugin({ 'cci.pipelines': { rows: [], repos: [], nextCursor: null, checkedAt: 0 } })
  await start(stub.bridge)
  const before = stub.calls.filter((r) => r.name === 'cci.pipelines').length
  stub.emit('cci.changed', { scope: 'pipelines' })
  await settle()
  const after = stub.calls.filter((r) => r.name === 'cci.pipelines').length
  assert.equal(after, before + 1)
  host.dispose()
})
