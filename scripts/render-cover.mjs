// The catalog cover, rendered from the dashboard's own view layer and stylesheet rather than
// drawn, so it cannot drift from what the plugin renders. The pipelines in it are invented.
import { shoot } from './media-render.mjs'
import { baseState, checkoutRun, failures } from './media-scene.mjs'

shoot('cover', {
  ...baseState,
  expanded: { p1: checkoutRun },
  failures
})
