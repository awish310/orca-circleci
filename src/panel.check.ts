import { defineCheck } from 'orca/testing'
import type { BranchView } from './model.ts'

const held = {
  id: 'j1',
  name: 'approval-alpha',
  status: 'on_hold' as const,
  type: 'approval' as const,
  jobNumber: 119589,
  durationMs: null,
  presentation: 'held' as const
}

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
        held,
        { id: 'j2', name: 'build', status: 'success', type: 'build', jobNumber: 119570, durationMs: 364000, presentation: 'passed' },
        { id: 'j3', name: 'deploy-alpha', status: 'blocked', type: 'build', jobNumber: 119590, durationMs: null, presentation: 'waiting' }
      ],
      heldJobs: [held]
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

const branch = (over: Record<string, unknown> = {}) => ({
  repo: 'web-app',
  branch: 'master',
  view,
  checkedAt: 1765440000000,
  ...over
})

export default defineCheck({
  noToken: { requests: { 'cci.status': { state: 'noToken' } } as never },
  secretsUnavailable: { requests: { 'cci.status': { state: 'secretsUnavailable' } } as never },
  noWorkspace: { requests: { 'cci.status': { state: 'noWorkspace' } } as never },
  ready: {
    requests: { 'cci.status': { state: 'ready' }, 'cci.branch': branch() } as never
  },
  noPipelines: {
    requests: {
      'cci.status': { state: 'ready' },
      'cci.branch': branch({ view: null })
    } as never
  },
  authError: {
    requests: {
      'cci.status': { state: 'ready' },
      'cci.branch': branch({ view: null, error: { kind: 'auth', message: 'CircleCI 401' } })
    } as never
  }
})
