import {
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  EmptyState,
  Input,
  RelativeTime,
  Row,
  Spinner,
  Stack,
  Text,
  atom,
  plugin,
  read,
  set,
  shell,
  type PanelContext
} from 'orca'
import type { BranchView, JobView, Presentation, WorkflowView } from './model.ts'
import type { CircleCIErrorView, SetupState } from './protocol.ts'
import './protocol.ts'

type BranchResult = {
  repo: string
  branch: string
  view: BranchView | null
  error?: CircleCIErrorView
  checkedAt: number
}

const state = atom<SetupState | 'loading'>('state', 'loading')
const branch = atom<BranchResult | null>('branch', null)
const draftToken = atom('draftToken', '')
const saveError = atom<string | null>('saveError', null)
const actionError = atom<CircleCIErrorView | null>('actionError', null)

async function refresh(): Promise<void> {
  const status = await plugin.request('cci.status')
  set(state, status.state)
  if (status.state !== 'ready') return
  set(branch, await plugin.request('cci.branch'))
}

export function setup(ctx: PanelContext): void {
  void refresh()
  // 'pipelines' is the dashboard's own cadence; only 'branch' is this sidebar's.
  ctx.subscriptions.push(
    plugin.on('cci.changed', ({ scope }) => {
      if (scope === 'branch') void refresh()
    })
  )
}

const TONE: Record<Presentation, 'success' | 'danger' | 'warning' | 'neutral' | 'accent'> = {
  passed: 'success',
  failed: 'danger',
  held: 'warning',
  running: 'accent',
  waiting: 'neutral'
}

const LABEL: Record<Presentation, string> = {
  passed: 'Passed',
  failed: 'Failed',
  held: 'Held',
  running: 'Running',
  waiting: 'Waiting'
}

function duration(ms: number | null): string {
  if (ms === null) return '—'
  const total = Math.round(ms / 1000)
  const minutes = Math.floor(total / 60)
  return minutes > 0 ? `${minutes}m ${String(total % 60).padStart(2, '0')}s` : `${total}s`
}

function jobUrl(result: BranchResult, workflow: WorkflowView, job: JobView): string {
  const base = `https://app.circleci.com/pipelines/gh/acme/${result.repo}/${result.view?.pipelineNumber}/workflows/${workflow.id}`
  // A held approval has a job_number but no job page to land on; its workflow is where you act.
  return job.type === 'approval' ? base : `${base}/jobs/${job.jobNumber}`
}

async function runAction(
  name: 'cci.rerun' | 'cci.cancel',
  input: { workflowId: string; fromFailed?: boolean }
): Promise<void> {
  const outcome = await plugin.request(name, input as never)
  if (!outcome.ok) set(actionError, outcome.error ?? null)
  else await refresh()
}

/** The job id awaiting a confirm, or null. Every approval confirms — dev holds included. */
const confirming = atom<string | null>('confirming', null)

type Failures = { tests: { classname: string; name: string; message: string }[]; truncated: boolean }
const expanded = atom<string | null>('expanded', null)
const failures = atom<Record<string, Failures>>('failures', {})

async function loadFailures(job: JobView, slug: string): Promise<void> {
  if (read(expanded) === job.id) {
    set(expanded, null)
    return
  }
  set(expanded, job.id)
  if (job.jobNumber === null || read(failures)[job.id]) return
  const result = await plugin.request('cci.failures', { slug, jobNumber: job.jobNumber })
  set(failures, { ...read(failures), [job.id]: result })
}

function FailureList({ job }: { job: JobView }) {
  const loaded = read(failures)[job.id]
  if (!loaded) return <Spinner label="Reading test results" />
  if (loaded.tests.length === 0) {
    return (
      <Text size="xs" muted>
        No failed tests reported. The job failed outside the test run.
      </Text>
    )
  }
  return (
    <Stack gap="xs">
      {loaded.tests.map((t) => (
        <Stack gap="none">
          <Text size="xs" tone="danger" truncate>
            {t.classname}
          </Text>
          <Text size="xs">{t.name}</Text>
          {t.message === '' ? null : (
            <Text size="xs" muted>
              {t.message}
            </Text>
          )}
        </Stack>
      ))}
      {loaded.truncated ? (
        <Text size="xs" muted>
          Showing the first 50 failures.
        </Text>
      ) : null}
    </Stack>
  )
}

function JobRow({
  result,
  workflow,
  job
}: {
  result: BranchResult
  workflow: WorkflowView
  job: JobView
}) {
  const isHeld = job.type === 'approval' && job.presentation === 'held'

  if (isHeld && read(confirming) === job.id) {
    return (
      <Row gap="xs" align="center">
        <Box grow shrink>
          <Text size="xs" tone="warning" weight="semibold" truncate>
            Approve {job.name}?
          </Text>
        </Box>
        <Button
          size="xs"
          tone="danger"
          onPress={async () => {
            set(confirming, null)
            const outcome = await plugin.request('cci.approve', {
              workflowId: workflow.id,
              jobId: job.id
            })
            if (!outcome.ok) set(actionError, outcome.error ?? null)
            else await refresh()
          }}
        >
          Confirm
        </Button>
        <Button size="xs" variant="ghost" onPress={() => set(confirming, null)}>
          Cancel
        </Button>
      </Row>
    )
  }

  return (
    <Row gap="sm" align="center">
      <Badge tone={TONE[job.presentation]}>{LABEL[job.presentation]}</Badge>
      <Box grow shrink>
        <Button variant="ghost" size="xs" onPress={() => shell.openExternal(jobUrl(result, workflow, job))}>
          {job.name}
        </Button>
      </Box>
      {isHeld ? (
        <Button size="xs" onPress={() => set(confirming, job.id)}>
          Approve
        </Button>
      ) : (
        <Text size="xs" muted>
          {duration(job.durationMs)}
        </Text>
      )}
    </Row>
  )
}

function JobBlock({
  result,
  workflow,
  job
}: {
  result: BranchResult
  workflow: WorkflowView
  job: JobView
}) {
  if (job.presentation !== 'failed') {
    return <JobRow result={result} workflow={workflow} job={job} />
  }
  return (
    <Stack gap="none">
      <Row gap="xs" align="center">
        <Box grow shrink>
          <JobRow result={result} workflow={workflow} job={job} />
        </Box>
        <Button
          size="xs"
          variant="ghost"
          icon={read(expanded) === job.id ? 'collapse' : 'expand'}
          tooltip="Failed tests"
          // The panel has no settings access, so `orgSlug`'s default is hardcoded here too, as in jobUrl above.
          onPress={() => void loadFailures(job, `gh/acme/${result.repo}`)}
        >
          Why
        </Button>
      </Row>
      {read(expanded) === job.id ? (
        <Box paddingX="sm">
          <FailureList job={job} />
        </Box>
      ) : null}
    </Stack>
  )
}

function ErrorNotice({ error }: { error: CircleCIErrorView }) {
  const message =
    error.kind === 'auth'
      ? 'CircleCI rejected the token. Check it is a personal API token and has not been revoked.'
      : error.kind === 'notFound'
        ? 'CircleCI has no project for this repository. It may not be set up there yet.'
        : error.kind === 'rateLimited'
          ? 'CircleCI is rate limiting this token. Checks will resume shortly.'
          : `Could not reach CircleCI: ${error.message}`

  return (
    <Callout tone={error.kind === 'auth' ? 'warning' : 'danger'} title="Cannot read pipelines">
      <Text size="sm">{message}</Text>
    </Callout>
  )
}

function SetupCard() {
  const error = read(saveError)
  return (
    <Stack gap="md">
      <Card title="Connect CircleCI" description="Paste a personal API token with the Write scope.">
        <Stack gap="sm">
          <Input
            label="CircleCI token"
            type="password"
            placeholder="CCIPAT_…"
            value={read(draftToken)}
            onChange={(value) => set(draftToken, value)}
          />
          <Button
            icon="check"
            onPress={async () => {
              const result = await plugin.request('cci.setToken', { token: read(draftToken) })
              if (!result.ok) {
                set(saveError, result.error ?? 'Could not store the token.')
                return
              }
              set(draftToken, '')
              set(saveError, null)
              await refresh()
            }}
          >
            Save token
          </Button>
          {error === null ? null : (
            <Text size="xs" tone="danger">
              {error}
            </Text>
          )}
        </Stack>
      </Card>
      <Text size="xs" muted>
        Stored in Orca's encrypted secrets, never in the plugin folder.
      </Text>
    </Stack>
  )
}

export function PipelineView({ result }: { result: BranchResult }) {
  if (result.error) return <ErrorNotice error={result.error} />

  if (!result.view) {
    return (
      <EmptyState
        icon="rocket"
        title="No pipelines yet"
        description={`CircleCI has not built ${result.branch} in this project.`}
      />
    )
  }

  return (
    <Stack gap="sm">
      <Stack gap="none">
        <Text weight="semibold">{result.repo}</Text>
        <Row gap="xs" align="center">
          <Text size="xs" muted truncate>
            {result.branch}
          </Text>
          <Text size="xs" muted>
            #{result.view.pipelineNumber}
          </Text>
        </Row>
        {result.checkedAt === 0 ? null : (
          <Text size="xs" muted>
            checked <RelativeTime at={result.checkedAt} />
          </Text>
        )}
      </Stack>
      {read(actionError) === null ? null : <ErrorNotice error={read(actionError)!} />}
      {result.view.workflows.map((workflow) => (
        <Collapsible
          title={`${workflow.name} — ${workflow.status}`}
          defaultOpen={!workflow.collapsedByDefault}
        >
          <Stack gap="xs">
            {workflow.jobs.map((job) => (
              <JobBlock result={result} workflow={workflow} job={job} />
            ))}
            <Row gap="xs">
              <Button size="xs" variant="outline" icon="refresh" onPress={() => void runAction('cci.rerun', { workflowId: workflow.id, fromFailed: false })}>
                Rerun
              </Button>
              {workflow.status === 'failed' ? (
                <Button size="xs" variant="outline" icon="refresh" onPress={() => void runAction('cci.rerun', { workflowId: workflow.id, fromFailed: true })}>
                  Rerun failed
                </Button>
              ) : null}
              {workflow.status === 'running' ? (
                <Button size="xs" variant="ghost" icon="stop" onPress={() => void runAction('cci.cancel', { workflowId: workflow.id })}>
                  Cancel run
                </Button>
              ) : null}
            </Row>
          </Stack>
        </Collapsible>
      ))}
    </Stack>
  )
}

export default function Panel() {
  const current = read(state)

  if (current === 'loading') return <Spinner label="Reading CircleCI" />
  if (current === 'noToken') return <SetupCard />

  if (current === 'secretsUnavailable') {
    return (
      <Callout tone="warning" title="Cannot store the token">
        <Text size="sm">
          Orca has no OS key store on this machine, so a token would not survive. Secrets cannot be
          stored here.
        </Text>
      </Callout>
    )
  }

  if (current === 'noWorkspace') {
    return (
      <EmptyState
        icon="folder"
        title="No workspace focused"
        description="Open a worktree and its branch's pipeline shows up here."
      />
    )
  }

  if (current === 'noSlug') {
    return (
      <EmptyState
        icon="branch"
        title="Not a GitHub repository"
        description="This workspace has no GitHub origin remote, so it has no CircleCI project."
      />
    )
  }

  const result = read(branch)

  return result ? <PipelineView result={result} /> : <Spinner label="Reading pipelines" />
}
