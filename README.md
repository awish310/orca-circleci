# CircleCI for Orca

![The CircleCI dashboard listing pipelines from four repositories, with a failed one opened to its failing tests and a held production approval](media/cover.png)

Two surfaces, each doing one job.

- **The sidebar panel** answers "did my push pass?" for the focused worktree's branch: its latest
  pipeline, every workflow and job with live status, held approvals released on confirmation, and
  a failed job expanding to the tests that actually broke.
- **The dashboard** answers "what's everything doing?": an org-wide, full-width list of pipelines,
  filterable to just yours, with any row drilling into its workflows. Open it from the CircleCI
  status bar item or the `cci.open` command.

Orca's built-in Checks panel does not cover this: it reads GitHub check-runs and GitLab pipelines,
it only appears once a PR exists, and it cannot release an approval hold.

## Setup

1. Generate a **personal API token** in CircleCI → User Settings → Personal API Tokens.
   Project tokens do not work; API v2 does not accept them.
2. Choose the **Write** scope. Read alone shows status and failures but cannot approve, rerun or
   cancel. Admin is never needed.
3. Open the CircleCI panel in Orca's right sidebar and paste the token.
4. Set **Organization slug** in the plugin's settings — `gh/your-org`, or `bb/your-org` on
   Bitbucket. There is no default; the dashboard says so rather than guessing an org.
5. The dashboard opens inside a folder workspace, and the plugin cannot create one. Add the
   folder you want it to live under once — `orca repo add --path ~/CircleCI --kind folder`
   (`--kind folder` matters; the default is `git`, which the dashboard will not match). Then
   `cci.open` writes the dashboard file into it and opens it.

The token is stored in Orca's encrypted secrets. It is never written to the plugin folder, never
logged, and never sent to the panel — the worker reads it at call time.

If Orca reports that secrets cannot be stored, the machine has no OS key store and the panel will
say so rather than silently dropping the token.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Organization slug | — | Which CircleCI org the dashboard lists; required, like `gh/your-org` |
| Excluded repositories | — | Comma-separated repo names to leave out |
| Poll interval while running | 15s | How often a pipeline with work in flight is rechecked |
| Poll interval when settled | 60s | How often a finished pipeline is rechecked |
| Dashboard refresh | 5 min | How often the org-wide list refreshes |
| Notify when a job needs approval | on | Desktop notification when a hold appears |
| Notify when my branch fails | on | Desktop notification when a workflow fails |
| Dashboard folder | `~/CircleCI` | The folder workspace the dashboard opens in; must already be added to Orca |

Notifications only fire for branches belonging to a workspace open in Orca. A repo's default branch
going red while you do not have it open shows in the dashboard and nowhere else.

## Things worth knowing

- The dashboard lists only projects you **follow** in CircleCI, and the 250 most recently built.
  A repo you do not follow will not appear.
- A pipeline's own state is not its build result, so each status badge costs a request. Status is
  resolved for the first 15 rows and cached; rows below show a dash rather than a colour they were
  never checked for.
- A `blocked` job is one waiting on an upstream approval, not a failure, and reads as *Waiting*.

## Screenshots

![The Approvals filter showing two held pipelines, one of them asking to confirm before it releases the hold](media/screenshot-approvals.png)

![The Failures filter showing two broken pipelines, one opened to the tests that failed](media/screenshot-failures.png)

![The same dashboard in Orca's light theme, with the failed checkout pipeline open](media/screenshot-light.png)

## Development

```bash
orca plugin test .      # 207 tests, no network, fixtures in fixtures/
orca plugin check .     # renders every panel state
orca plugin validate .  # manifest and host calls

node --experimental-strip-types scripts/render-cover.mjs        # media/cover.png
node --experimental-strip-types scripts/render-screenshots.mjs  # media/screenshot-*.png
node scripts/render-icon.mjs                                    # media/icon.png
```

The cover and screenshots are rendered from `src/dashboard/view.ts` and its real stylesheet, so
they cannot drift from what the dashboard draws; they only pose it, from the one invented org in
`scripts/media-scene.mjs`. `media/icon.png` takes its colours from the same stylesheet. All three
shell out to Chrome; set `CHROME` if it is not at the macOS default path.

Fixtures keep the shape of a real pipeline that happened to contain a held workflow, a failed
workflow and a passing setup workflow at once — the counts, states and Playwright attachment
markers are genuine, while every name, author and commit message is synthetic. They carry no
credentials, and no test needs a token.

## License

MIT. See [LICENSE](LICENSE).
