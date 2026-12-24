# CircleCI Dashboard and Status Chip Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the CircleCI plugin a full-window-width pipelines dashboard in an editor tab, opened from one fixed place, plus an always-visible status bar chip that opens it.

**Architecture:** The worker keeps every existing `plugin.request` handler and gains three things: a `cci.open` command that resolves a folder workspace and opens the dashboard file in it, a status bar chip it republishes as the poll loop runs, and a `slug` on `cci.failures`. The dashboard is a custom editor — a plain DOM frame, because custom editors cannot use the Orca components the sidebar panel is written in — so its view layer is new code that renders the same `BranchView`/`PipelineRow` data the panel already receives. The sidebar panel loses its Pipelines tab and becomes a single branch view.

**Tech Stack:** TypeScript, no build step. Orca plugin API 1 (`trusted-worker`), `orca/testing` run by `orca plugin test`, fixtures in `fixtures/`.

**Spec:** `docs/superpowers/specs/2026-12-12-circleci-dashboard-design.md`

## Global Constraints

- `engines.orca` must be `">=1.4.248"` — required by both `statusBarItems` and `frame: "isolated"`.
- `editor.open` paths must be **relative and inside the target workspace**. Absolute paths are refused even when they point inside. Verified by spike.
- The dashboard file is `.orca-circleci/pipelines.circleci-dashboard`, relative to the `dashboardFolder` workspace. Extension is `.circleci-dashboard`, never `.circleci`.
- New capability: `workspace:write` (for `editor.open` and `workspace.open`). `workspace:create` is **not** requested.
- New setting: `dashboardFolder`, default `~/Programming`.
- Custom editor frames have no network. All I/O stays in the worker, reached by `plugin.request`.
- The dashboard never writes edits back to its document.
- The token must never appear in anything the worker posts to a panel or editor frame.
- No test may require a live token. Every test runs against `fixtures/`.
- Comments: default to none. A comment earns its place only when the *why* is non-obvious.

## Review Focus

Input classes the spec implies but no task's own deliverable would naturally exercise. Each has its test placed in the task that owns the code.

1. **Two folder workspaces share the `dashboardFolder` path.** The spike found four rooted at `~/Programming`. Resolution must be deterministic, not "whichever `find` returned". → Task 2.
2. **Writing the dashboard file fails** (read-only folder, missing permission). The command must report it, not open a tab onto nothing. → Task 2.
3. **The token is revoked while the dashboard is open.** Every row must show the auth error; an empty list reads as "everything is green" and violates the "a panel that lies" anti-goal. → Task 5.
4. **Rows past the 15-row status head.** The dashboard shows far more rows than the 257 px panel did, so unresolved rows are common and must never render as passing. → Task 4.
5. **The focused workspace has no CircleCI project** (`noSlug`) or no token. The chip must clear itself, not hold the previous workspace's counts. → Task 3.

---

### Task 1: Fix the `cci.failures` project slug

`cci.failures` resolves the slug from the focused workspace, so expanding a failed job belonging to another repo queries the wrong project. The dashboard makes that the common case.

**Files:**
- Modify: `src/protocol.ts:70-74`
- Modify: `src/worker.ts:261-279`
- Modify: `src/panel.tsx:116-125`
- Test: `src/worker.test.ts`

**Interfaces:**
- Produces: `'cci.failures'` input becomes `{ slug: string; jobNumber: number }`. Every later task passes the slug of the pipeline it is showing, never the focused workspace's.

- [ ] **Step 1: Write the failing test** in `src/worker.test.ts`

```ts
test('cci.failures reads the slug it was given, not the focused workspace', async () => {
  const worker = await mountWorker(module, {
    host: mockHost({
      capabilities: CAPS,
      secrets: { token: 't' },
      results: { 'workspace.readContext': { workspaceId: 'w1', branch: 'master' } }
    })
  })
  fetchMock.expect('gh/acme/nova-orm/119589/tests')
  await worker.request('cci.failures', { slug: 'gh/acme/nova-orm', jobNumber: 119589 })
  assert.match(fetchMock.lastUrl, /gh\/acme\/nova-orm\/119589\/tests/)
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `orca plugin test .`
Expected: FAIL — the URL contains the focused workspace's repo.

- [ ] **Step 3: Add `slug: string` to `'cci.failures'`'s input in `src/protocol.ts`, use it in the handler in `src/worker.ts`, and pass `result.repo`'s slug from `loadFailures` in `src/panel.tsx`**

The handler no longer needs `target()`; it still needs the token. `loadFailures` gains a `slug` parameter supplied by `JobBlock`'s `result`.

- [ ] **Step 4: Run the full suite**

Run: `orca plugin test .`
Expected: PASS, 102 tests.

- [ ] **Step 5: Commit**

```bash
git add src/protocol.ts src/worker.ts src/panel.tsx src/worker.test.ts
git commit -m "fix: read failed tests from the pipeline's project, not the focused one"
```

---

### Task 2: Resolve the dashboard's fixed location and open it

**Files:**
- Create: `src/dashboard/locate.ts`
- Create: `src/dashboard/locate.test.ts`
- Modify: `orca-plugin.json`
- Modify: `src/worker.ts`
- Test: `src/worker.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const DASHBOARD_PATH = '.orca-circleci/pipelines.circleci-dashboard'
  export type FolderWorkspace = { id: string; kind: string; path: string; name: string }
  export function pickFolderWorkspace(
    workspaces: readonly FolderWorkspace[],
    folder: string
  ): FolderWorkspace | null
  export function expandHome(path: string, home: string): string
  ```
  Worker command id `cci.open`, registered with `orca.commands.register`.

**Manifest changes in this task:** `engines.orca` to `">=1.4.248"`; add `{ "kind": "workspace:write" }` to `capabilities`; add a `dashboardFolder` string setting defaulting to `~/Programming`; add `contributes.commands` with `{ "id": "cci.open", "title": "CircleCI: Pipelines", "when": "global" }` (no `action` — it runs in the worker).

- [ ] **Step 1: Write the failing tests** in `src/dashboard/locate.test.ts`

```ts
test('picks the folder workspace whose path matches', () => {
  const picked = pickFolderWorkspace(
    [
      { id: 'w1', kind: 'worktree', path: '/Users/s/Programming', name: 'web-app' },
      { id: 'w2', kind: 'folder', path: '/Users/s/Programming', name: 'Main agent' }
    ],
    '/Users/s/Programming'
  )
  assert.equal(picked?.id, 'w2')
})

test('ties break on the lowest id, so the same workspace wins every time', () => {
  const rows = [
    { id: 'w9', kind: 'folder', path: '/p', name: 'b' },
    { id: 'w2', kind: 'folder', path: '/p', name: 'a' }
  ]
  assert.equal(pickFolderWorkspace(rows, '/p')?.id, 'w2')
  assert.equal(pickFolderWorkspace([...rows].reverse(), '/p')?.id, 'w2')
})

test('no folder workspace at that path returns null', () => {
  assert.equal(pickFolderWorkspace([{ id: 'w1', kind: 'worktree', path: '/p', name: 'x' }], '/p'), null)
})

test('expandHome replaces a leading tilde only', () => {
  assert.equal(expandHome('~/Programming', '/Users/s'), '/Users/s/Programming')
  assert.equal(expandHome('/tmp/~x', '/Users/s'), '/tmp/~x')
})
```

> Covers Review Focus 1.

- [ ] **Step 2: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — `src/dashboard/locate.ts` does not exist.

- [ ] **Step 3: Implement `pickFolderWorkspace` and `expandHome` in `src/dashboard/locate.ts`**

Filter to `kind === 'folder'` and an exact path match, then sort by `id` and take the first, so a repeated call picks the same workspace.

- [ ] **Step 4: Run them and watch them pass**

Run: `orca plugin test .`
Expected: PASS.

- [ ] **Step 5: Write the failing worker tests** in `src/worker.test.ts`

```ts
test('cci.open writes the dashboard file, shows the workspace, opens it relatively', async () => {
  const worker = await mountWorker(module, {
    commands: ['cci.open'],
    host: mockHost({
      capabilities: CAPS,
      settings: { dashboardFolder: '/tmp/cci-fixture' },
      results: {
        'workspace.list': { workspaces: [{ id: 'f1', kind: 'folder', path: '/tmp/cci-fixture', name: 'x' }] },
        'workspace.open': { opened: true },
        'editor.open': { opened: true }
      }
    })
  })
  await worker.command('cci.open')
  assert.deepEqual(worker.host.callsOf('workspace.open')[0], { workspaceId: 'f1' })
  assert.deepEqual(worker.host.callsOf('editor.open')[0], {
    workspaceId: 'f1',
    path: '.orca-circleci/pipelines.circleci-dashboard'
  })
})

test('cci.open notifies and opens nothing when the folder is not in Orca', async () => {
  // settings.dashboardFolder points somewhere workspace.list does not list
  await worker.command('cci.open')
  assert.equal(worker.host.callsOf('editor.open').length, 0)
  assert.match(String(worker.host.callsOf('notifications.show')[0]?.body), /add .* to Orca/i)
})

test('cci.open reports a write failure instead of opening an empty tab', async () => {
  // dashboardFolder resolves to a path that cannot be written
  await worker.command('cci.open')
  assert.equal(worker.host.callsOf('editor.open').length, 0)
  assert.equal(worker.host.callsOf('notifications.show').length, 1)
})
```

> The third covers Review Focus 2. The second pins the spec's rule that it must not fall back to the focused worktree.

- [ ] **Step 6: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — `unknown command: cci.open`.

- [ ] **Step 7: Register `cci.open` in `src/worker.ts`'s `activate`**

Sequence: read `dashboardFolder` from settings, `expandHome` against `os.homedir()`, `workspace.list`, `pickFolderWorkspace`; null → `notifications.show` naming the folder and return; otherwise `mkdir` + write `DASHBOARD_PATH` under the workspace path if absent (wrap in try/catch → notify), then `workspace.open`, then `editor.open` with the **relative** path.

- [ ] **Step 8: Run the full suite and the manifest checks**

Run: `orca plugin test . && orca plugin validate .`
Expected: PASS, and validate exits 0.

- [ ] **Step 9: Commit**

```bash
git add orca-plugin.json src/dashboard/locate.ts src/dashboard/locate.test.ts src/worker.ts src/worker.test.ts
git commit -m "feat: open the dashboard in one fixed folder workspace"
```

---

### Task 3: Status bar chip

**Files:**
- Create: `src/chip.ts`
- Create: `src/chip.test.ts`
- Modify: `orca-plugin.json`
- Modify: `src/worker.ts`
- Test: `src/worker.test.ts`

**Interfaces:**
- Consumes: `cci.open` from Task 2 — the chip's `command`.
- Produces:
  ```ts
  export type ChipCounts = { holds: number; failures: number }
  export type Chip = { text: string; tone: 'neutral' | 'warning' | 'danger'; visible: boolean }
  export function countsOf(view: BranchView): ChipCounts
  export function chipFor(counts: ChipCounts | null): Chip
  ```
  `chipFor(null)` is the "nothing to report" chip and is what the worker publishes when there is no token or no project.

**Manifest changes in this task:** add `contributes.statusBarItems` with `{ "id": "cci", "command": "cci.open", "text": "CircleCI", "icon": "rocket" }`.

- [ ] **Step 1: Write the failing tests** in `src/chip.test.ts`

```ts
test('counts held approval jobs and failed workflows from a view', () => {
  const view = buildBranchView(/* fixtures: pipes.json + wf.json + the three job files */)
  assert.deepEqual(countsOf(view), { holds: 3, failures: 1 })
})

test('nothing waiting reads neutral with no counts', () => {
  assert.deepEqual(chipFor({ holds: 0, failures: 0 }), {
    text: 'CircleCI', tone: 'neutral', visible: true
  })
})

test('holds alone read warning', () => {
  assert.equal(chipFor({ holds: 3, failures: 0 }).text, 'CircleCI · 3 holds')
  assert.equal(chipFor({ holds: 3, failures: 0 }).tone, 'warning')
})

test('one hold is singular', () => {
  assert.equal(chipFor({ holds: 1, failures: 0 }).text, 'CircleCI · 1 hold')
})

test('failures win the tone and both counts show', () => {
  assert.deepEqual(chipFor({ holds: 3, failures: 1 }), {
    text: 'CircleCI · 3 holds · 1 failed', tone: 'danger', visible: true
  })
})

test('no token and no project hide the chip entirely', () => {
  assert.equal(chipFor(null).visible, false)
})
```

> The last covers Review Focus 5.

- [ ] **Step 2: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — `src/chip.ts` does not exist.

- [ ] **Step 3: Implement `countsOf` and `chipFor` in `src/chip.ts`**

`countsOf` sums `workflow.heldJobs.length` and counts workflows whose `status` is `failed`. `chipFor` is a pure mapping; failures set `danger`, holds alone set `warning`.

- [ ] **Step 4: Run them and watch them pass**

Run: `orca plugin test .`
Expected: PASS.

- [ ] **Step 5: Write the failing worker tests** in `src/worker.test.ts`

```ts
test('the chip is published on activate, before any poll', async () => {
  const worker = await mountWorker(module, { host: mockHost({ capabilities: CAPS }) })
  assert.equal(worker.host.callsOf('statusBar.update').length, 1)
})

test('a poll that finds holds updates the chip', async () => {
  // settings idlePollSeconds: 0.01, fixtures served to the fetch mock
  await waitFor(() => worker.host.callsOf('statusBar.update').length > 1)
  const last = worker.host.callsOf('statusBar.update').at(-1)
  assert.equal(last.tone, 'warning')
  assert.match(String(last.text), /3 holds/)
})

test('losing the project clears the chip rather than holding stale counts', async () => {
  // first poll resolves a slug, second returns no workspace
  const last = worker.host.callsOf('statusBar.update').at(-1)
  assert.equal(last.visible, false)
})
```

> The last covers Review Focus 5 at the worker level.

- [ ] **Step 6: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — no `statusBar.update` calls.

- [ ] **Step 7: Publish the chip from `src/worker.ts`**

Call `statusBar.update` once in `activate` with `chipFor(null)`. `pollOnce` is the only place that holds a `BranchView`, so it publishes too: `chipFor(countsOf(view))` on the path where it has one, and `chipFor(null)` on every early return (no token, no target, no view, throw). Its signature stays `Promise<Overall | null>` — the chip is a side effect, not a new return value, so `startPolling` is untouched.

- [ ] **Step 8: Run the full suite**

Run: `orca plugin test . && orca plugin validate .`
Expected: PASS, validate exits 0.

- [ ] **Step 9: Commit**

```bash
git add orca-plugin.json src/chip.ts src/chip.test.ts src/worker.ts src/worker.test.ts
git commit -m "feat: status bar chip carrying live hold and failure counts"
```

---

### Task 4: Dashboard view layer

Pure rendering, no Orca, no DOM globals beyond `document`. This is the task that replaces what the components panel gave us for free.

**Files:**
- Create: `src/dashboard/view.ts`
- Create: `src/dashboard/style.ts`
- Create: `src/dashboard/view.test.ts`

**Interfaces:**
- Consumes: `PipelineRow`, `CircleCIErrorView` from `src/protocol.ts`; `BranchView`, `JobView`, `WorkflowView`, `Presentation` from `src/model.ts`.
- Produces:
  ```ts
  export type Filter = 'all' | 'mine' | 'failure' | 'approval' | 'running'
  export type DashboardState = {
    rows: PipelineRow[]
    repos: string[]
    filter: Filter
    repo: string | null
    expanded: Record<string, BranchView>
    failures: Record<string, { classname: string; name: string; message: string }[]>
    error?: CircleCIErrorView
  }
  export type Dispatch = {
    setFilter(f: Filter): void
    setRepo(r: string | null): void
    toggle(row: PipelineRow): void
    approve(workflowId: string, jobId: string, jobName: string): void
    rerun(workflowId: string, fromFailed: boolean): void
    cancel(workflowId: string): void
    why(slug: string, jobNumber: number, jobId: string): void
    openExternal(url: string): void
  }
  export function rowsFor(state: DashboardState): PipelineRow[]
  export function render(state: DashboardState, dispatch: Dispatch): HTMLElement
  export const STYLE: string
  ```

- [ ] **Step 1: Write the failing tests** in `src/dashboard/view.test.ts`

```ts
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
})

test('an unresolved row renders a dash, never a passing label', () => {
  const el = render({ ...base, rows: [{ ...base.rows[0], status: 'unresolved' }] }, noopDispatch)
  assert.match(el.textContent, /—/)
  assert.doesNotMatch(el.textContent, /Passed/)
})

test('expanding a row renders its workflows and job names', () => {
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  assert.match(el.textContent, /approval-alpha/)
})

test('a held approval job renders an Approve control', () => {
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, noopDispatch)
  assert.ok(el.querySelector('[data-approve="approval-alpha"]'))
})

test('approving asks for confirmation before dispatching', () => {
  const calls = []
  const el = render(..., { ...noopDispatch, approve: (...a) => calls.push(a) })
  el.querySelector('[data-approve="approval-alpha"]').click()
  assert.equal(calls.length, 0)
  el.querySelector('[data-confirm="approval-alpha"]').click()
  assert.equal(calls.length, 1)
})

test('rerun and cancel dispatch straight through, no confirm', () => {
  const seen = []
  const el = render({ ...base, expanded: { [rowId]: branchViewFixture } }, {
    ...noopDispatch,
    rerun: (id, fromFailed) => seen.push(['rerun', id, fromFailed]),
    cancel: (id) => seen.push(['cancel', id])
  })
  el.querySelector('[data-rerun-failed]').click()
  el.querySelector('[data-cancel]').click()
  assert.deepEqual(seen, [['rerun', workflowId, true], ['cancel', runningWorkflowId]])
})

test('an error renders in place of the table', () => {
  const el = render({ ...base, error: { kind: 'auth', message: 'x' } }, noopDispatch)
  assert.match(el.textContent, /rejected the token/i)
  assert.equal(el.querySelector('table'), null)
})
```

> The unresolved-row test covers Review Focus 4. Reuse the `ErrorNotice` wording from `src/panel.tsx:260-275` so both surfaces say the same thing.

- [ ] **Step 2: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — `src/dashboard/view.ts` does not exist.

- [ ] **Step 3: Implement `rowsFor`, `render` and `STYLE`**

`render` builds and returns a detached element; it never touches `document.body`. Interactive controls carry `data-*` hooks so tests address them without class names. `STYLE` is a CSS string that reads every colour from the `--orca-*` variables — no literal colours — so the theme change handler in Task 5 needs no re-styling work. Rows that are `unresolved` render `—`. Each approval control renders its confirm sibling only once pressed.

- [ ] **Step 4: Run them and watch them pass**

Run: `orca plugin test .`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/dashboard/view.ts src/dashboard/style.ts src/dashboard/view.test.ts
git commit -m "feat: dashboard view layer, filters and job tree"
```

---

### Task 5: Wire the dashboard into a custom editor

**Files:**
- Create: `src/dashboard/main.ts`
- Create: `src/dashboard/main.test.ts`
- Modify: `orca-plugin.json`

**Interfaces:**
- Consumes: `render`, `rowsFor`, `STYLE`, `DashboardState`, `Dispatch` from Task 4; every `cci.*` request from `src/protocol.ts`.
- Produces: the editor entry. Default export is whatever an Orca custom editor entry module must export; it loads data through `plugin.request` only.

**Manifest changes in this task:** add `contributes.customEditors` with `{ "id": "dashboard", "title": "CircleCI", "extensions": [".circleci-dashboard"], "entry": "src/dashboard/main.ts", "frame": "isolated", "priority": "default", "contentKind": "text" }`, and `contributes.newFiles` with `{ "id": "dashboard", "title": "CircleCI Pipelines", "extension": ".circleci-dashboard" }`.

- [ ] **Step 1: Write the failing tests** in `src/dashboard/main.test.ts`

```ts
test('first paint asks the worker for pipelines', async () => {
  const host = mockEditorHost({ text: '' }, { fileType: '.circleci-dashboard' })
  await start(host)
  assert.ok(host.orca.requests.some((r) => r.name === 'cci.pipelines'))
})

test('an auth error reaches every row rather than an empty list', async () => {
  // cci.pipelines answers { rows: [], error: { kind: 'auth', ... } }
  await start(host)
  assert.match(root.textContent, /rejected the token/i)
  assert.doesNotMatch(root.textContent, /No pipelines listed/)
})

test('expanding a row asks for that pipeline with its own slug', async () => {
  root.querySelector('[data-expand="p1"]').click()
  await settle()
  const sent = host.orca.requests.find((r) => r.name === 'cci.pipeline')
  assert.equal(sent.input.slug, 'gh/acme/nova-orm')
})

test('Why asks for failures with the row\'s slug, not the focused workspace', async () => {
  const sent = host.orca.requests.find((r) => r.name === 'cci.failures')
  assert.equal(sent.input.slug, 'gh/acme/nova-orm')
})

test('the document is never edited', async () => {
  await start(host)
  await host.flush()
  assert.deepEqual(host.edits, [])
})

test('cci.changed triggers a reload', async () => {
  // post cci.changed; assert a second cci.pipelines request
})
```

> The auth-error test covers Review Focus 3. The `cci.failures` test is the cross-repo regression from Task 1, now at the surface that makes it common.

- [ ] **Step 2: Run them and watch them fail**

Run: `orca plugin test .`
Expected: FAIL — `src/dashboard/main.ts` does not exist.

- [ ] **Step 3: Implement the entry in `src/dashboard/main.ts`**

Inject `STYLE` into `document.head` once, hold `DashboardState` in a module variable, re-render into a single root on every change, and build `Dispatch` from `plugin.request` calls. Subscribe to `cci.changed` and refetch. Subscribe to `orca.on('theme', …)` only if any value cannot come from a `--orca-*` variable; prefer that it cannot happen.

- [ ] **Step 4: Run them and watch them pass**

Run: `orca plugin test . && orca plugin check . && orca plugin validate .`
Expected: PASS; check renders every scenario; validate exits 0.

- [ ] **Step 5: Confirm it draws, which the spike did not cover**

Run: `orca plugin dev load . --approve <fingerprint>` then `orca plugin dev request . cci.open` (or run the `cci.open` command), and look at the tab.
Expected: the dashboard renders in the editor tab rather than falling back to Source. If it falls back, the cause is in `customEditors` — `priority`, `extensions`, or `frame` — not in the view layer.

- [ ] **Step 6: Commit**

```bash
git add orca-plugin.json src/dashboard/main.ts src/dashboard/main.test.ts
git commit -m "feat: render the pipelines dashboard in an editor tab"
```

---

### Task 6: Retire the sidebar's Pipelines tab

**Files:**
- Modify: `src/panel.tsx` — delete `PipelinesTab`, `ROW_TONE`, the `tab`/`mine`/`repoFilter`/`pipelines`/`selected` atoms, `loadPipelines`, and the `Tabs`/`Tab` wrapper
- Modify: `src/panel.test.tsx` — delete the Pipelines-tab tests
- Modify: `src/panel.check.ts` — drop scenarios that only existed for that tab
- Modify: `README.md`

**Interfaces:**
- Consumes: nothing new.
- Produces: `Panel()` renders `PipelineView` directly. `PipelineView`'s `onBack` prop loses its only caller and goes with it.

- [ ] **Step 1: Write the failing test** in `src/panel.test.tsx`

```ts
test('the panel is a single branch view with no tab bar', async () => {
  const p = await show(panelHost({ /* ready, branch fixture */ }))
  assert.match(p.tree(), /web-app/)
  assert.equal(p.findAll({ component: 'Tabs' }).length, 0)
})
```

- [ ] **Step 2: Run it and watch it fail**

Run: `orca plugin test .`
Expected: FAIL — a `Tabs` node is present.

- [ ] **Step 3: Delete the Pipelines tab from `src/panel.tsx`**

`Panel()` returns `result ? <PipelineView result={result} /> : <Spinner … />`. Remove the now-unused imports (`Tabs`, `Tab`, `Select`, `RelativeTime` if nothing else uses it) — `orca plugin check` reports unused ones.

- [ ] **Step 4: Run the full suite**

Run: `orca plugin test . && orca plugin check .`
Expected: PASS, no warnings.

- [ ] **Step 5: Update `README.md`** — the four bullets at the top, and the "Things worth knowing" note about the Pipelines tab, now describe two surfaces: the sidebar for the current branch, the dashboard for everything. Add the one-time folder setup and the `dashboardFolder` setting to the settings table.

- [ ] **Step 6: Commit**

```bash
git add src/panel.tsx src/panel.test.tsx src/panel.check.ts README.md
git commit -m "refactor: sidebar keeps the branch view, dashboard owns the list"
```

---

### Task 7: Verify the whole thing and tag

**Files:**
- Modify: `orca-plugin.json` — `version` to `1.1.0`

- [ ] **Step 1: Run every check**

Run: `orca plugin test . && orca plugin check . && orca plugin validate . && orca plugin inspect .`
Expected: all pass; `inspect` lists `workspace:write` among the capabilities and both `panels` and `customEditors` under contributes.

- [ ] **Step 2: Install the new version and confirm the three routes**

Run: `orca plugin install . --approve <fingerprint>`, then check the palette entry, the chip, and the `+` menu each reach the dashboard.
Expected: all three open the same tab in the `dashboardFolder` workspace. The approval prompt names `workspace:write`.

- [ ] **Step 3: Confirm the sidebar panel still answers the branch question**

Run: `orca plugin shot local.circleci --out /tmp/panel.png` and read it.
Expected: a single branch view, no tab bar.

- [ ] **Step 4: Commit and tag**

```bash
git add orca-plugin.json
git commit -m "chore: 1.1.0"
git tag v1.1.0
```
