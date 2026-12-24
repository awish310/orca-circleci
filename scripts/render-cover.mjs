// The catalog cover, rendered from the dashboard's own view layer and stylesheet rather than
// drawn, so it cannot drift from what the plugin renders. The pipelines in it are invented.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { render } from '../src/dashboard/view.ts'
import { STYLE } from '../src/dashboard/style.ts'

const NOW = Date.UTC(2026, 11, 24, 14, 0, 0)
const min = (n) => NOW - n * 60_000

const noop = new Proxy({}, { get: () => () => {} })

const row = (o) => ({
  slug: `gh/acme/${o.repo}`,
  triggeredBy: 'dana',
  hasHold: o.status === 'held',
  ...o
})

const rows = [
  row({ pipelineId: 'p1', number: 4821, repo: 'checkout', branch: 'fix/tax-rounding', createdAt: min(3), status: 'failed', triggeredBy: 'dana' }),
  row({ pipelineId: 'p2', number: 1174, repo: 'platform', branch: 'main', createdAt: min(7), status: 'held', triggeredBy: 'ravi' }),
  row({ pipelineId: 'p3', number: 932, repo: 'web', branch: 'feat/onboarding-v2', createdAt: min(11), status: 'running', triggeredBy: 'dana' }),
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

const expanded = {
  p1: {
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
        jobs: [
          job('j5', 'approve-production', 'held', { type: 'approval' }),
          job('j6', 'publish', 'waiting', { jobNumber: null })
        ]
      }
    ]
  }
}

const failures = {
  j3: [
    { classname: 'checkout.spec.ts', name: 'applies tax to a discounted line item', message: 'expected 11.40 to equal 11.39' },
    { classname: 'checkout.spec.ts', name: 'sends the customer to Billing', message: 'Timed out waiting for /billing' }
  ]
}

const state = {
  rows,
  repos: ['billing', 'checkout', 'platform', 'web'],
  filter: 'all',
  repo: null,
  expanded,
  failures,
  armed: null,
  busy: {},
  nextCursor: null,
  loadingMore: false,
  autoFillExhausted: true,
  refreshing: false,
  checkedAt: min(2)
}

const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link'])
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

function toHtml(node) {
  if (typeof node === 'string') return esc(node)
  const attrs = Object.entries(node.attrs)
    .filter(([k, v]) => !k.startsWith('on') && v !== false && v !== null && v !== undefined)
    .map(([k, v]) => (v === true ? ` ${k}="true"` : ` ${k}="${esc(v)}"`))
    .join('')
  if (VOID.has(node.tag)) return `<${node.tag}${attrs}>`
  return `<${node.tag}${attrs}>${node.children.map(toHtml).join('')}</${node.tag}>`
}

// Orca's own dark values, lifted from the app's --orca-security-* family, which carries the
// same token names the plugin frame injects.
const TOKENS = `
html.dark {
  --orca-background: #0a0a0a;
  --orca-foreground: #f0f0f0;
  --orca-card: #171717;
  --orca-primary: #e5e5e5;
  --orca-primary-foreground: #171717;
  --orca-secondary: #262626;
  --orca-secondary-foreground: #f0f0f0;
  --orca-muted: #262626;
  --orca-muted-foreground: #acacac;
  --orca-accent: #404040;
  --orca-border: #ffffff1f;
  --orca-input: #ffffff26;
  --orca-ring: #737373;
  --orca-radius: 6px;
  --orca-font-sans: ui-sans-serif, -apple-system, "SF Pro Text", system-ui, sans-serif;
}
`

const html = `<!doctype html>
<html class="dark" lang="en">
<head><meta charset="utf-8"><style>${TOKENS}${STYLE}
html, body { background: var(--orca-background); }
body { -webkit-font-smoothing: antialiased; }
</style></head>
<body>${toHtml(render(state, noop, NOW))}</body>
</html>
`

// 1280x800 at 1.25 is the 1600x1000 the catalog wants, rendered at a window size the dashboard
// is actually used at — scaling a smaller viewport up crops the table out of the frame.
const out = fileURLToPath(new URL('../media/cover.png', import.meta.url))
const page = join(tmpdir(), 'cci-cover.html')
writeFileSync(page, html)

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const result = spawnSync(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--force-device-scale-factor=1.25',
  '--window-size=1280,800',
  `--screenshot=${out}`,
  pathToFileURL(page).href
])
if (result.error) {
  console.error(`Could not run ${chrome}. Set CHROME to a Chrome or Chromium binary.`)
  process.exit(1)
}
console.log(`wrote ${out}`)
