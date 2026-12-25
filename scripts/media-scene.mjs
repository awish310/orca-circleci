// One invented org, shared by every catalog image so the listing reads as one session.
import { min } from './media-render.mjs'

const row = (o) => ({ slug: `gh/acme/${o.repo}`, hasHold: o.status === 'held', ...o })

export const rows = [
  row({ pipelineId: 'p1', number: 4821, repo: 'checkout', branch: 'fix/tax-rounding', createdAt: min(3), status: 'failed', triggeredBy: 'dana' }),
  row({ pipelineId: 'p2', number: 1174, repo: 'platform', branch: 'main', createdAt: min(7), status: 'held', triggeredBy: 'ravi' }),
  // A hold whose sibling jobs are still running, so the badge reads Running while the Approvals
  // filter still finds it — the case MATCHES.approval exists for.
  row({ pipelineId: 'p3', number: 932, repo: 'web', branch: 'feat/onboarding-v2', createdAt: min(11), status: 'running', triggeredBy: 'dana', hasHold: true }),
  row({ pipelineId: 'p4', number: 4820, repo: 'checkout', branch: 'main', createdAt: min(26), status: 'passed', triggeredBy: 'ravi' }),
  row({ pipelineId: 'p5', number: 608, repo: 'billing', branch: 'chore/bump-deps', createdAt: min(41), status: 'passed', triggeredBy: 'mei' }),
  row({ pipelineId: 'p6', number: 931, repo: 'web', branch: 'main', createdAt: min(58), status: 'passed', triggeredBy: 'dana' }),
  row({ pipelineId: 'p7', number: 1173, repo: 'platform', branch: 'fix/retry-backoff', createdAt: min(74), status: 'failed', triggeredBy: 'mei' }),
  row({ pipelineId: 'p8', number: 607, repo: 'billing', branch: 'main', createdAt: min(96), status: 'passed', triggeredBy: 'ravi' }),
  row({ pipelineId: 'p9', number: 4819, repo: 'checkout', branch: 'feat/apple-pay', createdAt: min(128), status: 'passed', triggeredBy: 'mei' }),
  row({ pipelineId: 'p10', number: 1172, repo: 'platform', branch: 'main', createdAt: min(173), status: 'passed', triggeredBy: 'dana' })
]

const job = (id, name, presentation, o = {}) => ({
  id,
  name,
  status: presentation,
  type: 'build',
  jobNumber: 9000 + Number(id.replace(/\D/g, '')),
  durationMs: null,
  presentation,
  ...o
})

export const checkoutRun = {
  pipelineNumber: 4821,
  overall: 'failed',
  workflows: [
    {
      id: 'wf-build',
      name: 'build-and-test',
      status: 'failed',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [
        job('j1', 'lint', 'passed'),
        job('j2', 'unit', 'passed'),
        job('j3', 'e2e', 'failed'),
        job('j4', 'deploy-preview', 'waiting', { jobNumber: null })
      ]
    },
    {
      id: 'wf-release',
      name: 'release',
      status: 'on_hold',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [job('j5', 'approve-production', 'held', { type: 'approval' }), job('j6', 'publish', 'waiting', { jobNumber: null })]
    }
  ]
}

export const platformRun = {
  pipelineNumber: 1174,
  overall: 'held',
  workflows: [
    {
      id: 'wf-main',
      name: 'build-and-test',
      status: 'success',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [job('k1', 'lint', 'passed'), job('k2', 'integration', 'passed')]
    },
    {
      id: 'wf-ship',
      name: 'ship',
      status: 'on_hold',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [job('k3', 'approve-deploy', 'held', { type: 'approval' }), job('k4', 'rollout', 'waiting', { jobNumber: null })]
    }
  ]
}

/** Why p3 reads Running while the Approvals filter still finds it: the hold is in a second
 *  workflow, and the first one is still going. */
export const webRun = {
  pipelineNumber: 932,
  overall: 'running',
  workflows: [
    {
      id: 'wf-web',
      name: 'build-and-test',
      status: 'running',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [
        job('m1', 'lint', 'passed'),
        job('m2', 'unit', 'running'),
        job('m3', 'visual-regression', 'waiting', { jobNumber: null })
      ]
    },
    {
      id: 'wf-gate',
      name: 'gate',
      status: 'on_hold',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [job('m4', 'approve-staging', 'held', { type: 'approval' })]
    }
  ]
}

export const platformFailedRun = {
  pipelineNumber: 1173,
  overall: 'failed',
  workflows: [
    {
      id: 'wf-retry',
      name: 'build-and-test',
      status: 'failed',
      collapsedByDefault: false,
      heldJobs: [],
      jobs: [job('n1', 'lint', 'passed'), job('n2', 'unit', 'failed'), job('n3', 'contract', 'passed')]
    }
  ]
}

export const failures = {
  j3: [
    { classname: 'checkout.spec.ts', name: 'applies tax to a discounted line item', message: 'expected 11.40 to equal 11.39' },
    { classname: 'checkout.spec.ts', name: 'sends the customer to Billing', message: 'Timed out waiting for /billing' }
  ]
}

export const baseState = {
  rows,
  repos: ['billing', 'checkout', 'platform', 'web'],
  filter: 'all',
  repo: null,
  expanded: {},
  failures: {},
  armed: null,
  busy: {},
  nextCursor: null,
  loadingMore: false,
  autoFillExhausted: true,
  refreshing: false,
  checkedAt: min(2)
}
