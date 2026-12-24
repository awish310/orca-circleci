# CircleCI dashboard and status chip — design

Date: 2026-12-12
Status: approved by Shai, 2026-12-12
Builds on: `2026-12-11-orca-circleci-panel-design.md` (shipped as v1.0.0)

## Intent and why

v1.0.0 answers all four CircleCI questions inside Orca, but only through a 257 px sidebar panel.
Shai's follow-up: *"I want a link to the dashboard here so when I open it I can see all
pipelines / my pipelines"*, pointing at Orca's left nav (Tasks, Artifacts, Automations, Agent
Dashboard) and at CircleCI's own Pipelines page.

The underlying complaint is width, not placement. The Pipelines tab works, but at 257 px it shows
one truncated line per pipeline and makes him drill in one row at a time. CircleCI's web page shows
filter chips, repo, branch, trigger, timing and an expanded job tree at once — that is why he still
opens the browser for it.

**Orca's left nav is closed to plugins.** The manifest's contribution points are exhaustive
(`panels`, `commands`, `keybindings`, `statusBarItems`, `customEditors`, `newFiles`, `settings`,
`events`, `hooks`, `themes`, `terminalThemes`, `iconThemes`, `fonts`, `syntaxes`, `languagePacks`,
`vmRecipes`, `mcpServers`), panels are documented as right-sidebar only, and `sidebarCards` is
reserved — it must stay an empty array. There is also no host method that reveals a plugin's panel;
`commands.run` only reaches Orca's own built-in actions. So the literal request cannot be built, and
this design delivers the width he was actually after on the surfaces that do exist.

## Goals

1. **Every pipeline, readable at a glance.** A full-window-width dashboard in an editor tab:
   filter chips, one row per pipeline with repo / branch / trigger / timing / state, and inline
   expansion to the workflow and job tree.
2. **Act without leaving it.** Approve, rerun, rerun-from-failed and cancel from the dashboard, with
   the same confirm step v1 requires.
3. **Know without opening anything.** A status bar chip carrying live hold and failure counts,
   visible in every workspace.
4. **One press to the dashboard, from anywhere.** Pressing the chip opens the dashboard tab — in one
   fixed place, not in whichever worktree is focused. Proven reachable by the spike below.

## Non-goals

- Reproducing CircleCI's web UI beyond the pipelines list. No Insights, no test timing, no config
  editing, no triggering pipelines. Anything else stays a click through to circleci.com.
- Multiple dashboard tabs. One is enough; opening it again focuses the existing one if Orca allows.
- Making the dashboard work on browser clients. It is `frame: "isolated"`, desktop only.

## Anti-goals

Carried forward from v1, plus two this increment introduces:

- **Notification noise**, **an accidental deploy**, **rate-limit lockout**, **a panel that lies** —
  all unchanged, and the dashboard must not quietly weaken any of them. In particular it must not
  poll harder than the panel did just because it shows more rows.
- **A chip that cries wolf.** A status bar item is in Shai's eye all day. If its number is wrong,
  stale, or counts builds he does not care about, it is worse than no chip.
- **Two UIs that disagree.** The panel and the dashboard reading the same API and showing different
  answers would destroy trust in both. They must share the worker's data path, not re-derive it.

## Constraints

| Constraint | Consequence |
| --- | --- |
| No contribution point reaches Orca's left nav; `sidebarCards` is reserved | The literal ask is impossible; the dashboard lives in an editor tab |
| No host method shows a plugin panel | The chip cannot reveal the sidebar panel — it opens the dashboard instead, which it *can* do |
| Custom editors are **plain HTML/DOM frames** | The dashboard cannot use the Orca components `panel.tsx` is written in. Its view layer is new code, styled from `--orca-*` CSS variables, re-applied on `orca.on('theme', …)` |
| Custom editor frames have **no network**, same as panels | All I/O stays in the worker. The editor surface does get `plugin.request`, so it reuses every existing handler |
| Custom editors open **files**; `newFiles` creates an untitled one with a given suffix | The dashboard is backed by a `.circleci-dashboard` document. Not `.circleci` — that reads as the `.circleci/config.yml` directory and would confuse anyone browsing the repo |
| `editor.open` requires a path that is **relative and inside the target workspace** (spike-verified; absolute paths are refused even when they point inside) | The dashboard file lives inside a workspace folder. The plugin's own storage directory is unreachable |
| Nested relative paths work — `.orca-circleci/board.…` opened fine (spike-verified) | A dot-directory keeps the file out of sight, and out of git when the folder is not a repo |
| Folder workspaces are valid `editor.open` targets, and `workspace.open` switches to one (both spike-verified) | The dashboard need not live in a git repo |
| `workspace.create` only makes **git worktrees**; nothing creates a folder workspace | Shai adds the dashboard folder to Orca once, by hand. The plugin detects its absence and says so |
| Orca keeps no undo for custom editors | Irrelevant here — the dashboard never edits its document |
| `statusBarItems` needs `engines.orca >= 1.4.248` | Manifest floor rises from `>=1.4.247`. `frame: "isolated"` needs the same |
| A plugin with `main` **and** status bar items has its worker kept running while enabled | Fixes a real v1 weakness: background polling no longer depends on the panel being open |
| `statusBar.update` is desktop-only and resets on Orca restart | The worker must re-publish the chip on activate, not only on change |

## A defect this work must fix

`cci.failures` takes only `{ jobNumber }` and resolves the project slug from the **focused
workspace** (`src/worker.ts:261`). In today's Pipelines tab, expanding "Why" on a failed job from
`nova-orm` while `web-app` is focused queries `gh/acme/web-app/{jobNumber}/tests` — the wrong
project. It silently returns nothing or someone else's tests.

The dashboard makes cross-repo drill-in the common case, so this must be fixed first: `cci.failures`
gains a required `slug`, and both callers pass the slug of the pipeline they are showing.

## What the spike settled

Run 2026-12-12 against a throwaway `trusted-worker` plugin with one custom editor, then deleted
along with every file it wrote. Results:

| Probe | Result |
| --- | --- |
| `editor.open` with an absolute path **outside** the workspace | refused — `invalid_params: path must be relative and inside the workspace` |
| `editor.open` with an absolute path **inside** the workspace | refused, same message — absolute is rejected outright |
| `editor.open` with a **relative** path | `{ opened: true }` |
| `editor.open` with a **nested** relative path (`.orca-circleci/board.…`) | `{ opened: true }` |
| **Folder workspace** as the target | `{ opened: true }` |
| `workspace.open` on a folder workspace | `{ opened: true }` |
| `project.list` on this machine | 22 git projects, **0 folder projects** |

Three consequences:

1. **Keeping the dashboard file in the plugin's storage directory is impossible.** It must live
   inside a workspace, named relatively.
2. **Goal 4 is achievable.** A real file plus `workspace.open` + `editor.open` is a working
   one-press route; the untitled-document route, and the save-prompt question that came with it, are
   both moot.
3. **There is no stable folder workspace to inherit.** The ones present are transient
   agent-session workspaces rooted at `~/Programming`, so the plugin cannot rely on finding one.
   Shai adds the dashboard folder once.

Not covered by the spike, and left for the build to confirm: that a custom editor actually renders
in the tab rather than falling back to Source. The probes proved Orca accepted the open, not what it
drew.

## Approaches considered

Presented to Shai with mockups; he picked C.

**A. Dashboard in an editor tab.** The only full-width canvas a plugin gets. Delivers the actual
complaint. Costs a second view layer, because custom editors are DOM frames and cannot reuse the
components panel's code.

**B. Status bar chip only.** Cheap, always visible, and it fixes the worker-lifetime weakness. But
it cannot reveal the panel, and 257 px still cannot hold the table — so it does not solve the
problem that sent him to the browser.

**C. Both, B first — chosen.** The chip answers "is anything waiting on me?" without a click; the
dashboard answers "show me everything". Different questions, different surfaces. C is also the only
option where the chip becomes a genuine one-press route to the dashboard, because a status bar
item's command can open an editor tab even though it cannot show a panel. B ships first and is
independently useful, so if A turns out to be a slog there is still a gain.

**D. Keep everything in the sidebar and just make it denser — rejected.** Measured at 257 px there
is no arrangement that fits repo, branch, trigger, timing and state on one row. Density is not the
missing ingredient; width is.

**E. Open CircleCI's web page in Orca's embedded browser — rejected.** Orca's browser CLI exposes
only identity settings, there is no host method to open a URL in it, and it would be CircleCI's UI
rather than one that can act through the already-built worker. It also re-introduces the browser
trip the whole plugin exists to remove.

## Shape

### The split

Settled by Shai, 2026-12-12: **each surface does one job, and the Pipelines tab is removed from the
sidebar.**

- **Sidebar panel** keeps only "This branch" — the workspace-aware view it is shaped for. Its tab
  bar disappears; it becomes a single view. `PipelinesTab`, the `mine` / `repoFilter` / `pipelines` /
  `selected` atoms and the tab atom are deleted from `panel.tsx`.
- **Dashboard** owns the all-pipelines list.
- `PipelineView` — the workflow/job tree — exists in both, because both need it. The sidebar keeps
  the components version; the dashboard gets a DOM equivalent. This is the one deliberate
  duplication, and it is view-layer only: both render the same `BranchView` from `src/model.ts`.

### The dashboard

A custom editor on `.circleci-dashboard` documents, `priority: "default"`, `frame: "isolated"`,
`contentKind: "text"`.

**It lives in one fixed place, not in a worktree.** Settled by Shai, 2026-12-12: he adds one folder
to Orca by hand — `~/Programming`, or a dedicated `~/CircleCI` — and the dashboard always opens
there. The worker writes `.orca-circleci/pipelines.circleci-dashboard` inside it and opens that
relative path against that folder workspace. `~/Programming` is not a git repository, so the
dot-directory is invisible to git; a dedicated folder is cleaner still.

Resolution order, each step spike-verified:

1. Read the folder path from a new `dashboardFolder` setting (default `~/Programming`).
2. `workspace.list` → find a `kind: "folder"` workspace whose `path` matches.
3. None matching → the command shows a notification naming the folder and telling him to add it to
   Orca; it does not silently fall back to the focused worktree, which would scatter dashboard
   tabs across repos and defeat the point.
4. Found → write the file if absent, `workspace.open`, then `editor.open` with the relative path.

Reached by:

- the command palette — `CircleCI: Pipelines`, a worker command running the sequence above;
- pressing the status bar chip, which runs the same command;
- the tab bar `+` menu via `newFiles`, which creates an untitled document in whatever workspace is
  focused. *Builder's call: keep this as a convenience, but it is the one route that does not land
  in the fixed place.*

Layout, full window width:

- **Filter chips**: All pipelines · Mine · Failure · Needs approval · Running, plus a repo picker.
  Counts ride on the state chips. `Mine` and the repo picker map to the existing `cci.pipelines`
  input; the three state filters are applied client-side over resolved rows.
- **Table**: commit subject + pipeline number, repo · branch · sha, trigger (actor), start time,
  state chip.
- **Expansion in place** — a row opens its workflow and job tree beneath it, rather than replacing
  the list the way the sidebar's drill-in does. Held jobs carry Approve; failed jobs expand again to
  their failed test names.
- Every row and job links out to circleci.com via `shell.openExternal`.

The document itself is inert — the dashboard renders from the worker and never writes edits back, so
it never goes dirty and never prompts to save. Its content is a one-line marker; nothing is stored
in it.

### The chip

`contributes.statusBarItems`, one item, `id: "cci"`, pressing it runs the `CircleCI: Pipelines`
command.

- Nothing waiting: `CircleCI` in `neutral` tone, no counts.
- Holds: `CircleCI · 3 holds` in `warning` tone.
- Failures: `CircleCI · 1 failed` in `danger` tone. Failures win the tone when both are present;
  both counts show.
- No token or no key store: hidden entirely (`visible: false`) rather than showing a broken chip.

Counts come from the same poll the notifications already use, scoped the same way — **pipelines on
branches belonging to an open Orca workspace**, so the chip obeys the existing notification scope
rather than inventing a second one. A repo's `master` going red while it is not open in Orca shows
in the dashboard and nowhere else, exactly as v1 decided.

The worker re-publishes the chip on `activate`, because `statusBar.update` does not survive an Orca
restart.

## How it works

```
src/circleci.ts     unchanged
src/model.ts        unchanged
src/repo.ts         unchanged
src/protocol.ts     cci.failures gains `slug`; add cci.dashboard for the first paint
src/worker.ts       + command handler, + chip publishing, + editor.open
src/panel.tsx       Pipelines tab removed; becomes a single view
src/dashboard.ts    new — DOM view layer for the custom editor
src/dashboard.css   new — styled from --orca-* variables
```

**Settings.** One addition: `dashboardFolder`, the path of the folder workspace the dashboard opens
in, defaulting to `~/Programming`. The existing seven settings are unchanged.

**Capabilities.** One addition: `workspace:write`, required by both `editor.open` and
`workspace.open`. This is a real widening — the granted text covers opening and renaming workspaces,
hiding projects, focusing terminals and running Orca's built-in commands — and Shai will see it on
the approval prompt as a new fingerprint. Everything else is unchanged. No new capability is needed
for `statusBar.update`. `workspace:create` is **not** requested: the plugin never creates a
workspace, it only opens one Shai already added.

**Data path.** The dashboard calls the same `cci.pipelines`, `cci.pipeline`, `cci.failures`,
`cci.approve`, `cci.rerun` and `cci.cancel` handlers the panel calls. No new worker logic beyond the
command, the chip, and the `slug` fix. The anti-goal "two UIs that disagree" is met structurally:
there is one data path and two renderers.

**Polling.** Unchanged intervals. The dashboard subscribes to `cci.changed` like the panel does.
Status resolution keeps its 15-row head cap and terminal-only cache — the dashboard shows more rows,
so rows past the head still render without a state chip until resolved, and must say so rather than
implying "unknown = fine".

## Testing

Existing 101 tests stay green; the ones covering `PipelinesTab` move or are deleted with it.

- `src/dashboard.test.ts` — the DOM view layer against the same `fixtures/`. The dashboard never
  edits its document, so `mockEditorHost` (which exists to test document *sync*) is the wrong tool
  for the body of it: keep rendering in pure functions that take a view model and return an element
  tree, assert on those directly in Node, and use `mockEditorHost` only for the document plumbing.
  Covers: filter chips narrow the rows; expansion renders the job tree; Approve confirms before
  dispatching; a cross-repo failed job requests the **right slug**.
- `src/worker.test.ts` — chip text and tone for each state; chip hidden with no token; chip
  re-published on activate. For the open sequence: the command resolves `dashboardFolder` to a
  folder workspace, writes the file when absent, and calls `workspace.open` then `editor.open` with
  a **relative** path; and when no folder workspace matches, it notifies instead of opening anything
  in the focused worktree.
- A regression test for the `cci.failures` slug defect, red before the fix.
- `orca plugin check` gains dashboard states alongside the existing six panel scenarios.

No test may require a live token, and the token must still never appear in anything the worker posts
to a panel or editor frame.

## Left to the builder

- Exact DOM structure and class naming in `dashboard.ts`; whether to hand-roll or use a tiny
  template helper.
- How the repo picker is populated when the first page contains only some repos.
- Whether expansion state survives a refresh, and whether the dashboard remembers its filters across
  opens (`storage:own` is already granted).
- Keyboard behaviour in the dashboard — at minimum, visible focus on every interactive row.
- Whether `editor.open` on an already-open dashboard focuses that tab or opens a duplicate.
- Whether `dashboardFolder` is matched by exact path or by prefix, and what happens when two folder
  workspaces share the path (the spike found four rooted at `~/Programming`).

## Decisions

Settled by Shai, 2026-12-12:

1. **Approach C**, built in the order: chip → dashboard → point the chip at the dashboard.
2. **Split the jobs.** The sidebar keeps "This branch" only; the dashboard owns the all-pipelines
   list. The sidebar's Pipelines tab is removed rather than kept in parallel.
3. **One fixed place, set up once.** The dashboard opens in a folder workspace Shai adds to Orca,
   not in whichever worktree happens to be focused. He chose the one-time setup over the zero-setup
   alternative (a file in the focused worktree's `.git/`) because he wants one canonical dashboard,
   not a tab per repo.

Accepted alongside those, and worth him seeing again before approval:

- **`workspace:write` is a new capability** on the approval prompt — it grants opening and renaming
  workspaces, hiding projects, focusing terminals and running built-in commands, not just opening a
  file. It is required by both `editor.open` and `workspace.open`, so decision 3 cannot be built
  without it.
- **A one-time manual step.** Until the folder is added to Orca, the dashboard command will tell him
  to add it rather than opening anything.
