# Orca CircleCI Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An Orca sidebar plugin that answers four CircleCI questions — did my push pass, is a deploy waiting on me, why did it fail, how is everything doing — without leaving Orca.

**Architecture:** A `trusted-worker` plugin. The worker owns every side effect: the CircleCI HTTP client, the token in encrypted secrets, the poll loop, the cache in `orca.storage`, and notifications. The panel is a pure components tree that renders a view model the worker hands it over `plugin.request`. Pure logic (`circleci.ts`, `model.ts`) takes its dependencies as parameters so it tests in Node against recorded fixtures with no network.

**Tech Stack:** TypeScript (no build step — Orca transpiles on load), Orca components panel API, Orca plugin test kit (`orca/testing`), CircleCI API v2.

**Spec:** `docs/superpowers/specs/2026-12-11-orca-circleci-panel-design.md`

## Global Constraints

- `engines.orca` must be `">=1.4.246"` (components panels and build-less entries need it).
- The plugin id **must not start with `orca-`** — reserved, validation refuses it. Use id `circleci` in the folder `orca-circleci`.
- Panel render limits: **512 KiB of data, 5000 nodes, 16 KiB per text, 1 KiB per label prop**. Never send an unfiltered `/tests` response to the panel — one real job is 238 KB / 884 records.
- Panel width is **257 px**. No multi-column tables; vertical lists, truncated labels, status as `Badge` or icon.
- Panels have **no network**. Every HTTP call lives in the worker.
- Components panels **always close when hidden** — `whenHidden: "keep"` is ignored. Panel state must rebuild from the worker on open.
- A worker save restarts the worker and drops in-memory state. Caches and last-seen status live in `orca.storage`.
- **Personal API token only** — project tokens do not work on API v2. v1 targets a **Write**-scoped token.
- **Every approval confirms**, dev holds included.
- Notifications fire **only** for branches of workspaces open in Orca, on two triggers: a job entering `on_hold`, and a workflow transitioning to `failed`.
- Capabilities, exactly: `secrets:own`, `workspace:read`, `storage:own`, `settings:own`, `notifications:show`. No others.
- Fixtures live in `fixtures/` and carry no credentials. No task may require a live token.
- `GET /pipeline?org-slug=…&mine=…` covers only the projects Shai **follows** in CircleCI, and the
  250 most recently built. A repo he does not follow never appears — empty states must say that
  rather than implying the repo has no pipelines.
- A pipeline's own `state` is **not** its build result. Status comes from its workflows, so every
  status badge in the Pipelines tab costs a separate request and must be capped and cached.

## Review Focus

1. **A branch name containing `/`** (`refactor/react-native-maps` is a real one) must be percent-encoded in `?branch=`, or the pipeline query silently returns the wrong branch or 404. — Task 1.
2. **No workspace focused** (`workspace.readContext` returns `null`) must render an empty state, not throw. — Task 4.
3. **401 vs 403/404** must read differently: an expired or wrong-scoped token is a fixable user problem, a repo not on CircleCI is not. A generic "failed" sends the user to the browser, defeating the plugin. — Task 1.
4. **A branch with no pipeline ever run** returns `items: []`, which must render as "no pipelines yet", not as an error or a spinner that never resolves. — Task 5.
5. **`secrets.protection` returning `unavailable`** makes `secrets.set` fail, so the setup card must say the token cannot be stored instead of silently discarding it. — Task 4.

---

### Task 1: Scaffold, manifest, and the CircleCI client

**Files:**
- Create: `orca-plugin.json`, `src/circleci.ts`, `tsconfig.json` (via scaffold)
- Test: `src/circleci.test.ts`

**Interfaces:**
- Consumes: nothing. Fixtures in `fixtures/`.
- Produces:
  - `type Fetcher = (url: string, init?: { headers?: Record<string, string>; method?: string }) => Promise<{ status: number; json(): Promise<unknown> }>`
  - `class CircleCI { constructor(token: string, fetcher: Fetcher) }`
  - `CircleCI.listPipelines(slug: string, branch: string): Promise<Pipeline[]>`
  - `CircleCI.listWorkflows(pipelineId: string): Promise<Workflow[]>`
  - `CircleCI.listJobs(workflowId: string): Promise<Job[]>`
  - `CircleCI.listFailedTests(slug: string, jobNumber: number): Promise<FailedTest[]>`
  - `CircleCI.listOrgPipelines(orgSlug: string, mine: boolean, pageToken?: string): Promise<{ pipelines: OrgPipeline[]; nextPageToken: string | null }>`
  - `type OrgPipeline = { id: string; number: number; slug: string; repo: string; branch: string | null; createdAt: number; triggeredBy: string }`
  - `type WorkflowStatus = 'success' | 'running' | 'not_run' | 'failed' | 'error' | 'failing' | 'on_hold' | 'canceled' | 'unauthorized'`
  - `type JobStatus = 'success' | 'running' | 'not_run' | 'failed' | 'retried' | 'queued' | 'not_running' | 'infrastructure_fail' | 'timedout' | 'on_hold' | 'terminated-unknown' | 'blocked' | 'canceled' | 'unauthorized'`
  - `type Pipeline = { id: string; number: number; state: string; branch: string | null; createdAt: number }`
  - `type Workflow = { id: string; name: string; status: WorkflowStatus; createdAt: number }`
  - `type Job = { id: string; name: string; status: JobStatus; type: 'approval' | 'build'; jobNumber: number | null; startedAt: number | null; stoppedAt: number | null }`
  - `type FailedTest = { classname: string; name: string; message: string; runTime: number }`
  - `class CircleCIError extends Error { kind: 'auth' | 'notFound' | 'rateLimited' | 'network' | 'unknown'; status: number }`

- [ ] **Step 1: Scaffold the plugin**

```bash
cd /Users/shaiyahav/Programming/orca-circleci
orca plugin create . --template worker-panel --id circleci --name "CircleCI" --json
git init && git add -A && git commit -m "chore: scaffold Orca plugin"
```

Then set `engines.orca` to `">=1.4.246"`, the panel `icon` to `"rocket"`, `title` to `"CircleCI"`, and `capabilities` to exactly the five in Global Constraints. Delete the scaffold's counter logic from `src/worker.ts`, `src/panel.tsx` and `src/protocol.ts`.

- [ ] **Step 2: Write the failing tests**

In `src/circleci.test.ts`, loading `fixtures/pipes.json`, `fixtures/wf.json`, `fixtures/jobs_*.json`, `fixtures/tests.json` and passing a stub `Fetcher` that records the URL it was called with:

```ts
test('listWorkflows returns setup, tests and the continuation workflow', ...)
  // asserts 3 workflows, names ['web','tests','setup'], statuses ['on_hold','failed','success']
test('listJobs marks approval jobs by type', ...)
  // in jobs_f734e364…, approval-alpha has type 'approval' and status 'on_hold'
test('listJobs keeps jobNumber null for a held approval job', ...)
test('listPipelines percent-encodes a branch containing a slash', ...)
  // asserts the recorded URL contains 'branch=refactor%2Freact-native-maps'
test('listFailedTests returns only result==="failure"', ...)
  // fixtures/tests.json has 884 records; asserts length 2
test('listOrgPipelines sends org-slug and mine=true', ...)
  // asserts the recorded URL is /pipeline?org-slug=gh%2Facme&mine=true
test('listOrgPipelines derives repo name from the project slug', ...)
  // 'gh/acme/web-app' -> repo 'web-app'
test('a 401 raises CircleCIError with kind "auth"', ...)
test('a 404 raises CircleCIError with kind "notFound"', ...)
test('a 429 raises CircleCIError with kind "rateLimited"', ...)
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL — `src/circleci.ts` has no such exports.

- [ ] **Step 4: Implement `src/circleci.ts`**

Base URL `https://circleci.com/api/v2`. Auth via the `Circle-Token` header. Every response maps through a small normalizer so the panel never sees raw API shapes; ISO timestamps become epoch ms. `listFailedTests` pages on `next_page_token` until exhausted and filters to `result === 'failure'` **before returning** — the full set never leaves this function.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS, 8 tests.

- [ ] **Step 6: Commit**

```bash
git add orca-plugin.json src/circleci.ts src/circleci.test.ts
git commit -m "feat: add CircleCI API client with fixture-backed tests"
```

---

### Task 2: The view model

**Files:**
- Create: `src/model.ts`
- Test: `src/model.test.ts`

**Interfaces:**
- Consumes: `Pipeline`, `Workflow`, `Job` from Task 1.
- Produces:
  - `function buildBranchView(pipeline: Pipeline, workflows: Workflow[], jobsByWorkflow: Record<string, Job[]>): BranchView`
  - `type BranchView = { pipelineNumber: number; workflows: WorkflowView[]; overall: 'passed' | 'failed' | 'running' | 'held' }`
  - `type WorkflowView = { id: string; name: string; status: WorkflowStatus; collapsedByDefault: boolean; jobs: JobView[]; heldJobs: JobView[] }`
  - `type JobView = { id: string; name: string; status: JobStatus; type: 'approval' | 'build'; jobNumber: number | null; durationMs: number | null; presentation: 'passed' | 'failed' | 'running' | 'held' | 'waiting' }`

- [ ] **Step 1: Write the failing tests**

In `src/model.test.ts`, built from the Task 1 fixtures:

```ts
test('a blocked job presents as "waiting", not "failed"', ...)
  // deploy-alpha has status 'blocked' -> presentation 'waiting'
test('an on_hold approval job presents as "held"', ...)
test('the setup workflow is collapsed by default', ...)
  // collapsedByDefault true for 'setup', false for 'web' and 'tests'
test('heldJobs lists only approval jobs awaiting a decision', ...)
  // approval-alpha, approval-dev2, approval-dev3; not approval-dev or approval-prod (both success)
test('overall is "failed" when any workflow failed, even with another held', ...)
  // the fixture pipeline has web:on_hold and tests:failed -> 'failed'
test('durationMs is null for a job that never started', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL — `buildBranchView` is not defined.

- [ ] **Step 3: Implement `buildBranchView` in `src/model.ts`**

Pure, no imports beyond Task 1's types. `overall` precedence, highest first: `failed`, `held`, `running`, `passed` — a failure outranks a hold because it needs action sooner.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/model.ts src/model.test.ts
git commit -m "feat: shape pipeline data into the panel view model"
```

---

### Task 3: Repo resolution and project discovery

**Files:**
- Create: `src/repo.ts`
- Test: `src/repo.test.ts`

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces:
  - `function slugFromRemote(remoteUrl: string): string | null` — `git@github.com:acme/web-app.git` and `https://github.com/acme/web-app.git` both give `gh/acme/web-app`
  - `function readOriginRemote(repoPath: string, readFile: (p: string) => Promise<string>): Promise<string | null>` — parses `.git/config`, following a worktree's `.git` file to its real git dir
  - `function discoverProjects(projects: { path: string; kind: string }[], exists: (p: string) => Promise<boolean>, readFile: (p: string) => Promise<string>): Promise<TrackedRepo[]>`
  - `type TrackedRepo = { slug: string; path: string; name: string }`

- [ ] **Step 1: Write the failing tests**

```ts
test('slugFromRemote parses an SSH remote', ...)        // -> 'gh/acme/web-app'
test('slugFromRemote parses an HTTPS remote', ...)
test('slugFromRemote returns null for a non-GitHub remote', ...)
test('readOriginRemote follows a worktree .git file to the real config', ...)
  // a .git FILE containing 'gitdir: /repo/.git/worktrees/foo' resolves to /repo/.git/config
test('discoverProjects keeps only git projects that have .circleci/config.yml', ...)
test('discoverProjects skips a repo whose remote is not GitHub', ...)
```

Use in-memory `readFile`/`exists` stubs — no real filesystem.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement `src/repo.ts`**

All three take their filesystem access as parameters so they test without touching disk; the worker passes `node:fs/promises` bindings. **No `child_process`** — parse `.git/config` directly, which the spike proved works and avoids spawning.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/repo.ts src/repo.test.ts
git commit -m "feat: resolve CircleCI project slugs from Orca workspaces"
```

---

### Task 4: Worker core — token, branch resolution, and the branch request

**Files:**
- Modify: `src/worker.ts`, `src/protocol.ts`
- Test: `src/worker.test.ts`

**Interfaces:**
- Consumes: Tasks 1, 2, 3.
- Produces, declared in `src/protocol.ts`:
  - `'cci.status': { output: { state: 'noToken' | 'noWorkspace' | 'noSlug' | 'secretsUnavailable' | 'ready' } }`
  - `'cci.setToken': { input: { token: string }; output: { ok: boolean; error?: string } }`
  - `'cci.branch': { output: { repo: string; branch: string; view: BranchView | null; error?: CircleCIErrorView; checkedAt: number } }`
  - `type CircleCIErrorView = { kind: 'auth' | 'notFound' | 'rateLimited' | 'network' | 'unknown'; message: string }`

- [ ] **Step 1: Write the failing tests**

In `src/worker.test.ts` using `mountWorker` with the manifest's capabilities:

```ts
test('cci.status is "noToken" before a token is stored', ...)
test('cci.setToken writes to secrets and status becomes "ready"', ...)
  // assert worker.host.data().secrets holds it
test('cci.setToken reports secretsUnavailable when secrets.protection is unavailable', ...)
  // host.respond('secrets.protection', { protection: 'unavailable' })
test('cci.status is "noWorkspace" when workspace.readContext answers null', ...)
test('cci.branch joins readContext.workspaceId to workspace.list for the path', ...)
  // readContext gives { workspaceId, branch }; the path comes from the matching workspace.list row
test('cci.branch surfaces a 401 as an auth error rather than throwing', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement the handlers in `src/worker.ts`**

`activate(orca)` registers `orca.panels.handle` for the three names above. Branch resolution: `workspace.readContext` gives `{ workspaceId, branch }` but **no path**, so join `workspaceId` against `workspace.list().workspaces[].id` to get `path`, then `readOriginRemote` → `slugFromRemote`. The token is read once per call from `secrets.get` and never logged, never returned, and never posted to the panel. Every CircleCI call is wrapped so a `CircleCIError` becomes an `error` field on the result rather than a rejection.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker.ts src/protocol.ts src/worker.test.ts
git commit -m "feat: resolve the active branch's pipeline in the worker"
```

---

### Task 5: Panel — setup card and the "This branch" tab

**Files:**
- Modify: `src/panel.tsx`
- Create: `src/panel.check.ts`
- Test: `src/panel.test.tsx`

**Interfaces:**
- Consumes: the Task 4 protocol.
- Produces: the panel's default export; check scenarios `noToken`, `ready`, `failed`, `held`, `noPipelines`, `noWorkspace`. The workflow/job renderer is extracted as `PipelineView({ view, repo, branch, onBack })` so Task 8 can point it at a pipeline picked from the list instead of the focused worktree's; `onBack` is omitted in the branch tab.

- [ ] **Step 1: Write the failing tests**

Using `mount` with a stubbed `plugin.request`:

```ts
test('with no token the panel shows the setup card and a password input', ...)
test('typing a token calls cci.setToken', ...)        // panel.type(...), panel.press('Save')
test('secretsUnavailable shows a Callout explaining the token cannot be stored', ...)
test('a ready branch view lists each workflow with its status badge', ...)
test('the setup workflow renders collapsed', ...)
test('a branch with no pipelines shows an EmptyState, not an error', ...)
test('no focused workspace shows an EmptyState naming the cause', ...)
test('an auth error tells the user the token is invalid, distinct from notFound', ...)
test('pressing a job row opens its CircleCI URL via shell.openExternal', ...)
  // mockHost refuses shell.openExternal without a press, so this also proves the gesture is real
test('no host call is made for shell.openExternal on load', ...)
  // assert panel.refusals is empty after mount with no interaction
```

The job URL is `https://app.circleci.com/pipelines/{slug}/{pipelineNumber}/workflows/{workflowId}/jobs/{jobNumber}`; a held approval job has no `jobNumber`, so it links to the workflow instead.

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement `src/panel.tsx`**

State in keyed atoms (no hooks, no DOM). `setup(ctx)` kicks the first `cci.status`, then `cci.branch`. Layout within 257 px: `Collapsible` per workflow, `List`/`ListItem` per job with an `IconName` for status and a `Badge` for `type: 'approval'`; names truncate. The token `Input` uses `type="password"`. Write `src/panel.check.ts` with `defineCheck` covering the six scenarios.

- [ ] **Step 4: Run the tests and the renderer**

Run: `orca plugin test . --json` → PASS
Run: `orca plugin check . --json` → no errors in any scenario

- [ ] **Step 5: Commit**

```bash
git add src/panel.tsx src/panel.check.ts src/panel.test.tsx
git commit -m "feat: render the active branch's pipeline in the panel"
```

---

### Task 6: Approve, rerun, and cancel — with confirmation

**Files:**
- Modify: `src/circleci.ts`, `src/worker.ts`, `src/protocol.ts`, `src/panel.tsx`
- Test: `src/actions.test.ts`, extend `src/panel.test.tsx`

**Interfaces:**
- Produces:
  - `CircleCI.approve(workflowId: string, approvalRequestId: string): Promise<void>`
  - `CircleCI.rerun(workflowId: string, options: { fromFailed: boolean }): Promise<{ workflowId: string }>`
  - `CircleCI.cancel(workflowId: string): Promise<void>`
  - Protocol: `'cci.approve': { input: { workflowId: string; jobId: string }; output: { ok: boolean; error?: CircleCIErrorView } }`, and the same shape for `'cci.rerun'` (plus `fromFailed: boolean`) and `'cci.cancel'`.

- [ ] **Step 1: Write the failing tests**

```ts
test('approve posts to /workflow/{id}/approve/{jobId} using the job id, not jobNumber', ...)
  // held jobs have jobNumber null; using it would build a broken URL
test('rerun with fromFailed posts from_failed: true', ...)
test('approving an already-approved job surfaces the API error, not a crash', ...)
test('pressing Approve shows a confirmation and does not call the worker yet', ...)
test('confirming calls cci.approve exactly once', ...)
test('cancelling the confirmation calls nothing', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement the three endpoints and the confirm flow**

Confirmation is a two-state row inside the panel — the Approve button is replaced in place by "Confirm" / "Cancel", rather than an overlay. **Every** approval confirms, dev holds included, per the spec. The confirming row names the job so the two visible holds are distinguishable at 257 px.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/circleci.ts src/worker.ts src/protocol.ts src/panel.tsx src/actions.test.ts src/panel.test.tsx
git commit -m "feat: approve, rerun and cancel workflows with confirmation"
```

---

### Task 7: Failure detail

**Files:**
- Modify: `src/worker.ts`, `src/protocol.ts`, `src/panel.tsx`
- Test: extend `src/worker.test.ts`, `src/panel.test.tsx`

**Interfaces:**
- Produces: `'cci.failures': { input: { jobNumber: number }; output: { tests: FailedTest[]; truncated: boolean } }`

- [ ] **Step 1: Write the failing tests**

```ts
test('cci.failures returns only the two real failures from the 884-record fixture', ...)
test('cci.failures truncates past 50 failures and flags truncated', ...)
test('expanding a failed job lists the failed test names', ...)
test('a Playwright failure whose message is only attachment pointers shows no message body', ...)
  // fixtures/tests.json: both failures carry only [[ATTACHMENT|…]] — the panel must not print that
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement**

The worker caps the list at 50 failures and strips `[[ATTACHMENT|…]]` markers from `message`; when nothing survives stripping, the panel shows the test name alone plus a link out. This is what keeps the response far below the 512 KiB panel limit.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker.ts src/protocol.ts src/panel.tsx src/worker.test.ts src/panel.test.tsx
git commit -m "feat: show failed test names for a failed job"
```

---

### Task 8: The "Pipelines" tab — one org-wide list, filterable, drillable

**Files:**
- Modify: `src/worker.ts`, `src/protocol.ts`, `src/panel.tsx`, `orca-plugin.json`
- Test: extend `src/worker.test.ts`, `src/panel.test.tsx`

**Interfaces:**
- Consumes: `listOrgPipelines` and `OrgPipeline` (Task 1), `buildBranchView` (Task 2).
- Produces:
  - `'cci.pipelines': { input: { mine: boolean; repo: string | null; cursor?: string }; output: { rows: PipelineRow[]; nextCursor: string | null; repos: string[]; checkedAt: number } }`
  - `type PipelineRow = { pipelineId: string; number: number; slug: string; repo: string; branch: string; createdAt: number; status: 'passed' | 'failed' | 'running' | 'held' | 'unresolved' }`
  - `'cci.pipeline': { input: { pipelineId: string; slug: string }; output: { view: BranchView | null; repo: string; branch: string; error?: CircleCIErrorView } }`
- Adds `contributes.settings`: `orgSlug` (string, default `"gh/acme"`), `excludedRepos` (string, comma-separated, default `""`), `activePollSeconds` (number, default 15), `idlePollSeconds` (number, default 60), `pipelinesPollMinutes` (number, default 5), `notifyOnHold` (boolean, default true), `notifyOnFailure` (boolean, default true).

- [ ] **Step 1: Write the failing tests**

```ts
test('cci.pipelines requests mine=true by default', ...)
test('cci.pipelines with mine=false requests everyone', ...)
test('cci.pipelines resolves status for only the first 15 rows', ...)
  // assert exactly 15 calls to /pipeline/{id}/workflow for a 40-row page
test('rows past the first 15 report status "unresolved", never "passed"', ...)
test('a resolved status is reused from storage on the next call', ...)
  // second cci.pipelines call fires zero workflow requests for the same pipeline ids
test('cci.pipelines filters to a single repo when repo is given', ...)
test('cci.pipelines omits repos named in excludedRepos', ...)
test('repos[] lists every distinct repo in the returned page, sorted', ...)
test('cci.pipeline returns the same BranchView shape as cci.branch', ...)
test('the Pipelines tab renders a row per pipeline with repo, branch and number', ...)
test('toggling Mine/Everyone re-requests with the flipped flag', ...)
test('pressing a row drills in and shows that pipeline\\'s workflows', ...)
test('the back control returns to the list with filters preserved', ...)
  // mine/repo selections survive the round trip
test('an org with no followed projects shows an EmptyState naming following, not "no pipelines"', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement**

`Tabs` with values `branch` and `pipelines`. The list is a vertical `List`; at 257 px each row stacks
repo + `#number` on the first line and branch + `RelativeTime` on the second, with the status dot
leading and the branch truncating. Filters sit in a `Toolbar` above: a `RadioGroup` for
Mine/Everyone and a `Select` for the repo.

Status resolution is the expensive part and the reason for the 15-row cap: fire the
`/pipeline/{id}/workflow` calls concurrently, map each pipeline's workflows through the same
precedence as `buildBranchView().overall`, and write results into `orca.storage` keyed by pipeline
id so re-opening the tab costs nothing. Anything unresolved renders without a badge — never as
`passed`, which would read as a green build that was never checked.

Drill-in is panel state, not a new view: a `selectedPipeline` atom switches the branch component's
source from `cci.branch` to `cci.pipeline`. The back control clears it. Filters live in their own
atoms so they survive the round trip.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker.ts src/protocol.ts src/panel.tsx orca-plugin.json src/worker.test.ts src/panel.test.tsx
git commit -m "feat: add an org-wide pipelines tab with filters and drill-in"
```

---

### Task 9: Polling and notifications

**Files:**
- Modify: `src/worker.ts`
- Test: extend `src/worker.test.ts`

**Interfaces:**
- Produces: `'cci.changed'` posted to panels (`PluginPanelEvents`) with `{ scope: 'branch' | 'repos' }`.

- [ ] **Step 1: Write the failing tests**

```ts
test('a job entering on_hold notifies once and not again on the next poll', ...)
  // last-seen status lives in orca.storage; assert one notifications.show call across two polls
test('a workflow transitioning to failed notifies', ...)
test('a failure on a branch with no open Orca workspace does not notify', ...)
test('a worker restart does not re-announce statuses already seen', ...)
  // mountWorker again with the same storage; assert zero notifications
test('notifyOnHold=false suppresses hold notifications', ...)
test('a rateLimited error backs off instead of polling at the active interval', ...)
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `orca plugin test . --json`
Expected: FAIL.

- [ ] **Step 3: Implement**

The poll loop picks its interval from the current state: anything running or held → `activePollSeconds`, otherwise `idlePollSeconds`; `rateLimited` doubles the interval up to a 10-minute ceiling. Last-seen status per workflow id is persisted in `orca.storage` and compared before notifying, so a restart is silent. Notifications only fire for branches present in `workspace.list`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `orca plugin test . --json`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker.ts src/worker.test.ts
git commit -m "feat: poll adaptively and notify on holds and failures"
```

---

### Task 10: Ship

**Files:**
- Create: `README.md`
- Modify: `orca-plugin.json` (version `1.0.0`)

- [ ] **Step 1: Full verification**

Run each and fix anything it reports:
```bash
orca plugin test . --json
orca plugin check . --json
orca plugin validate . --json
```
Expected: all exit `0`.

- [ ] **Step 2: Capture the panel states**

Run: `orca plugin shot circleci --panel circleci --out .orca/shots --json` for the light and dark themes. Read each PNG and fix anything that looks wrong at 257 px — truncation, cramped rows, unreadable badges.

- [ ] **Step 3: Show the access surface**

Run: `orca plugin inspect . --json` and show Shai what it contributes and what it asks for, before he approves.

- [ ] **Step 4: Write `README.md`**

What it does, the four questions it answers, how to get a Write-scoped token, and the note that the token lives only in Orca's encrypted secrets.

- [ ] **Step 5: Commit and tag**

```bash
git add -A
git commit -m "chore: v1.0.0"
git tag v1.0.0
```

Publishing to a public catalog is **not** part of this plan — it uses Shai's GitHub identity and happens only if he asks.
