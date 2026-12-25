// The catalog screenshots, posed from the same invented org as the cover.
import { shoot } from './media-render.mjs'
import { baseState, checkoutRun, failures, platformFailedRun, platformRun, webRun } from './media-scene.mjs'

// The cover's view in Orca's light theme, so the listing shows both.
shoot('screenshot-light', { ...baseState, expanded: { p1: checkoutRun }, failures }, { theme: 'light' })

// Armed, not approved: releasing a hold asks first, which is the state worth showing.
shoot('screenshot-approvals', {
  ...baseState,
  filter: 'approval',
  expanded: { p2: platformRun, p3: webRun },
  armed: 'k3'
})

shoot('screenshot-failures', {
  ...baseState,
  filter: 'failure',
  expanded: { p1: checkoutRun, p7: platformFailedRun },
  failures
})
