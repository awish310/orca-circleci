# Orca CircleCI panel — design

Date: 2026-12-11
Status: approved by Shai, 2026-12-11

## Intent and why

Shai works in Orca worktrees across ~20 `acme` repos, all on CircleCI. Today every CI
question is a browser trip: did my push pass, is a deploy waiting on me, why did it fail, how
is everything doing. The goal is to answer all four inside Orca, in a sidebar section, without
tabbing out.

Orca cannot help with this today. Its built-in Checks panel reads GitHub check-runs and GitLab
pipelines only — there is no CircleCI string anywhere in the app bundle — and it is PR-scoped
(`FolderWorkspacePrChecksPanel`), so between pushing a branch and opening a PR it shows nothing.
It also cannot approve a held job, and 19 of the 20 repos gate deploys behind `type: approval`.

## Goals

1. **Did my push pass?** The active workspace's branch → its latest pipeline → every workflow and
   job with live status, auto-refreshing.
2. **Approve a deploy hold.** Approve a held job, rerun a workflow (or rerun-from-failed), cancel
   a running one.
3. **Why did it fail?** Name the failed jobs and the failed tests within them, in-panel.
4. **Every pipeline in one list.** All pipelines across the org in one chronological list, filterable
   to just the ones Shai triggered, with any row drilling into that pipeline's workflows and jobs —
   the same view the branch tab shows, pointed at a pipeline he picked rather than the focused
   worktree's.

## Non-goals

- Reproducing CircleCI's web UI. The panel answers the four questions above; anything else is a
  click through to circleci.com via `shell.openExternal`.
- Triggering new pipelines, editing config, managing env vars, contexts, orbs, or billing.
- Insights, test-timing analytics, or flake tracking.
- Any VCS other than GitHub (`gh/acme/*`), and any CI other than CircleCI.

## Anti-goals

Things that would make this a failure even if it technically worked:

- **Notification noise.** If it interrupts on builds Shai does not care about, he turns it off and
  the plugin is dead. Silence is the default; interruptions must be earned.
- **An accidental deploy.** A misclick that approves a production hold is worse than a browser trip.
- **Rate-limit lockout.** Polling 20 repos aggressively and getting the token throttled breaks CI
  visibility for everything else that token is used for.
- **A panel that lies.** Stale data presented as live is worse than an obvious "last checked 3m ago".

## Constraints

Established by inspection and by a working spike, not assumed:

| Constraint | Consequence |
| --- | --- |
| Panel frames have **no network**; plugin **workers do** (`hasFetch: true`, live 200 from CircleCI) | All I/O lives in the worker; the panel only talks to the worker over `plugin.request` |
| Panel width measured at **257 px** (889 tall) | No wide tables. Vertical lists, truncated labels, status as `Badge`/icon. A multi-column "grid" is not available |
| Components panel render limits: **512 KiB data, 5000 nodes** | A single job's `/tests` response is 238 KB / 884 records. The worker must filter to failures and send only those |
| Components panels **always close when hidden** (`whenHidden: keep` is ignored) | Panel state must be rebuildable from the worker on every open; the worker owns all caching |
| Worker restarts on every save and drops in-memory state | Caches and last-seen status live in `orca.storage` |
| Project API tokens **do not work on API v2** | Personal API token only |
| CircleCI scoped tokens (since 2026-10-15): Read / Write / Admin | Read covers goals 1, 3, 4. Write adds goal 2. Admin never needed |
| Dynamic config is **not** a complication | `/pipeline/{id}/workflow` returns `setup`, `tests` and the continuation `web` together |

## Approaches considered

**1. Trusted worker + components panel — chosen.**
`--template worker-panel`. The worker owns the CircleCI client, the poll loop, the token, and the
cache; the panel renders with Orca's own components. Proven end to end by the spike: worker
fetched live pipeline data, panel rendered and screenshotted. Looks native, themes for free,
survives panel close, and the worker can keep watching while the panel is hidden — which is what
makes "a deploy is waiting on you" reachable as a notification.

**2. HTML panel + worker — rejected.**
The frame has no network either, so it still needs the identical worker; the only difference is
hand-rolling tables, badges and theming that Orca already provides. More code, worse integration.
The one thing it buys — arbitrary layout — is not worth much at 257 px.

**3. Worker only: commands, notifications, status bar — rejected.**
Cheapest, and genuinely useful for goal 2. But the request was a dedicated section, and goals 1,
3 and 4 all want a surface to look at.

**4. Shell out to the `circleci` CLI — rejected.**
That CLI does config validation and local job execution. It cannot list pipelines, walk workflows,
or approve a hold. The REST API does all three.

## Shape

One sidebar section (icon `rocket`), two tabs:

**Tab "This branch"** — the default, workspace-aware.
- Header: repo + branch + pipeline number, and a relative "last checked".
- One collapsible block per workflow (`web`, `tests`, `setup`), each showing its status.
- Inside, jobs as a list: status icon, name, duration. `type: approval` jobs render distinctly from
  `build` jobs, and `blocked` jobs read as "waiting on an approval" rather than as failures.
- Action buttons on the workflow: Approve (per held job), Rerun, Rerun from failed, Cancel. Approve
  is `POST /workflow/{workflow_id}/approve/{approval_request_id}`, where `approval_request_id` is
  the held job's own `id` from the job list — not its `job_number`, which held jobs do not have.
- A failed job expands to its failed test names, pulled from `/tests` and filtered in the worker.
- Every row has a click-through to circleci.com.

**Tab "Pipelines"** — one chronological list across the whole org, newest first, from
`GET /pipeline?org-slug=gh/acme&mine=<bool>`.
- A `Mine` / `Everyone` toggle flips the `mine` parameter; `Mine` is the default.
- A repo `Select` narrows to one project; "All repos" is the default. Both filters are applied by
  the worker, and the repo options come from the slugs present in the returned page.
- Each row: repo name, branch, pipeline number, status badge, relative time.
- **Pressing a row drills in** — the panel switches to the pipeline view and renders that pipeline's
  workflows and jobs, with a back control returning to the list. This is the same component the
  branch tab uses; only its source changes.

Status is not on the pipeline object — a pipeline's `state` describes the pipeline, not the build
result, which lives on its workflows. The worker therefore resolves status with one
`/pipeline/{id}/workflow` call per row, for the **visible top 15 only**, concurrently, cached in
`orca.storage` by pipeline id. Rows past 15 show without a badge until scrolled to. A naive
implementation that resolves all 250 would fire 250 requests on every open.

**First run** — when no token is stored, the panel shows a setup card: a password `Input` that
writes to `secrets.set`, and a line naming the scope to pick (Read, or Write for approvals).

## How it works

**Manifest.** `engines.orca: ">=1.4.246"` (components panels and build-less entries need it).
The plugin **id must not start with `orca-`** — that prefix is reserved and validation refuses it,
and the id defaults to the folder name. Since the folder is `orca-circleci`, scaffold with an
explicit `--id circleci`. *Builder's call, flagged because it fails late and confusingly.*

```
src/circleci.ts   Pure API client: pipelines, workflows, jobs, tests, approve/rerun/cancel.
                  No Orca imports, fully unit-testable.
src/model.ts      Shapes API responses into the panel's view model. Pure.
src/protocol.ts   The typed panel <-> worker contract (declaration merging on 'orca').
src/worker.ts     Owns token, poll loop, cache, notifications. Resolves workspace -> repo slug.
src/panel.tsx     Renders the view model. No logic beyond display and dispatch.
```

**Resolving the repo.** The worker gets the active workspace from `workspace.readContext`
(`workspace:read`), then derives `gh/acme/<repo>` from that path's `origin` remote by running
`git -C <path> remote get-url origin`. *Builder's call: if spawning a process from the worker turns
out to be blocked, parse `.git/config` with `node:fs` instead — worker fs access is already proven.*

**Polling.** Adaptive, to respect the rate-limit anti-goal:
- A pipeline with anything running or held: every 15 s.
- A settled pipeline: every 60 s.
- "All repos": every 5 minutes, and only while that tab is open.
- All intervals are settings, so they can be tuned without a code change.

**Notifications.** Off by default except two cases, both earned: a workflow on a branch belonging to
an open Orca workspace transitions to `failed`, and a job on such a branch enters `on_hold`. The
worker compares against last-seen status in `orca.storage` so a restart does not re-announce
history. *Decision for Shai — see below.*

**Failure detail.** `/tests` is fetched for failed jobs only, paginated fully, filtered to
`result: "failure"` in the worker, and only the failures cross to the panel. For Jest/unit jobs the
record's `message` carries the assertion and is shown inline. For Playwright e2e the `message` holds
only attachment pointers, so the panel shows the failed test names and links out. *Pulling the
`error-context.md` artifact into the panel is explicitly v2 — see Open questions.*

## Capabilities requested

| Capability | Why |
| --- | --- |
| `secrets:own` | Store the CircleCI token encrypted |
| `workspace:read` | Current repo and branch |
| `storage:own` | Cache pipelines and last-seen status across worker restarts |
| `settings:own` | Tracked repo list, poll intervals, notification preferences |
| `notifications:show` | Failure and approval-waiting alerts |

Not requested, and worth stating: `terminal:send`, `terminal:read`, `agent:launch`,
`workspace:write`, `appearance:write`, `automation:*`, `history:read`.

## Testing

`orca plugin test` covers `circleci.ts` and `model.ts` against recorded fixtures in `fixtures/`,
captured from the real `web-app` pipeline used in the spike, which contains a held workflow, a
failed workflow and a successful setup workflow in one payload, plus 884 test records with two
real Playwright failures. They carry no credentials. **The whole plugin is built against these**,
so no token is needed until Shai enters his own into the panel's setup card on first run. Panel rendering is checked with
`orca plugin check` plus `orca plugin shot` states for: no token, loading, all-green, failed, and
held-awaiting-approval.

## Left to the builder

- Exact component composition per row, within the 257 px constraint.
- Cache key and eviction strategy in `orca.storage`.
- Pagination handling for `/tests` beyond the first page.
- Error and offline presentation (CircleCI unreachable, token expired, 401 vs 403).
- Whether `setup` workflows are collapsed by default (they almost always pass and are noise).

## Decisions

Settled by Shai, 2026-12-11:

1. **Tracked repos: auto-discovered — now largely by the API itself.** `GET /pipeline?org-slug=`
   returns pipelines for the projects Shai follows in `gh/acme`, which *is* the discovery, and
   supersedes walking `~/Programming` for the Pipelines tab. Local discovery
   (`discoverProjects`) is still needed to map a focused worktree to its slug for the branch tab.
   Settings still hold exclusions. **Caveat:** the org endpoint covers projects Shai *follows* in
   CircleCI and the 250 most recently built; a repo he does not follow will not appear, and the
   empty state must say so rather than implying the repo has no pipelines.
2. **Notifications: two triggers, both scoped to open Orca workspaces.** A job entering `on_hold`,
   and a workflow transitioning to `failed`. A tracked repo's `master` going red while it is *not*
   open in Orca does **not** notify — it shows in the "All repos" tab and nowhere else.
3. **Approving always confirms.** Every approval takes a confirm step, including dev holds.
   Shai chose this over the prod-only guard: at 257 px the approval rows sit close together and an
   accidental deploy is the worse outcome.
4. **v1 builds against a Write-scoped token** and ships all four goals in the first pass, approvals
   included. The Read token used for the spike is superseded and should be revoked.
