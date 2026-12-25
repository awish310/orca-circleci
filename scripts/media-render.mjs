// Shared rig for the catalog images: the dashboard's own view layer and stylesheet, serialized
// to HTML and shot in headless Chrome. Nothing here draws the UI — it only poses it.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { render } from '../src/dashboard/view.ts'
import { STYLE } from '../src/dashboard/style.ts'

/** Fixed so a re-run reproduces every file byte for byte. */
export const NOW = Date.UTC(2026, 11, 24, 14, 0, 0)
export const min = (n) => NOW - n * 60_000

/** The view calls dispatch only from handlers, which serializing drops. */
export const noop = new Proxy({}, { get: () => () => {} })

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

// Orca's own values, lifted from the app's --orca-security-* family, which carries the same
// token names the plugin frame injects.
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
html.light {
  --orca-background: #ffffff;
  --orca-foreground: #0a0a0a;
  --orca-card: #ffffff;
  --orca-primary: #171717;
  --orca-primary-foreground: #fafafa;
  --orca-secondary: #f5f5f5;
  --orca-secondary-foreground: #171717;
  --orca-muted: #f5f5f5;
  --orca-muted-foreground: #696969;
  --orca-accent: #f5f5f5;
  --orca-border: #e5e5e5;
  --orca-input: #e5e5e5;
  --orca-ring: #a1a1a1;
  --orca-radius: 6px;
  --orca-font-sans: ui-sans-serif, -apple-system, "SF Pro Text", system-ui, sans-serif;
}
`

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

/**
 * 1280x800 at 1.25 is the 1600x1000 the catalog wants, rendered at a window size the dashboard
 * is actually used at — scaling a smaller viewport up crops the table out of the frame.
 */
export function shoot(name, state, { theme = 'dark' } = {}) {
  const html = `<!doctype html>
<html class="${theme}" lang="en">
<head><meta charset="utf-8"><style>${TOKENS}${STYLE}
html, body { background: var(--orca-background); }
body { -webkit-font-smoothing: antialiased; }
</style></head>
<body>${toHtml(render(state, noop, NOW))}</body>
</html>
`
  const out = fileURLToPath(new URL(`../media/${name}.png`, import.meta.url))
  const page = join(tmpdir(), `cci-${name}.html`)
  writeFileSync(page, html)
  const result = spawnSync(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1.25',
    '--window-size=1280,800',
    `--screenshot=${out}`,
    pathToFileURL(page).href
  ])
  if (result.error) {
    console.error(`Could not run ${CHROME}. Set CHROME to a Chrome or Chromium binary.`)
    process.exit(1)
  }
  console.log(`wrote ${out}`)
}
