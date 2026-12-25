// The catalog icon: one pipeline fanning out into the workflows the dashboard drills into.
// Colours are the dashboard's own dark-mode states (src/dashboard/style.ts, html.dark), so the
// listing and the plugin agree on what green, amber and red mean.
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PASS = '#3fb950'
const HOLD = '#d29922'
const FAIL = '#f85149'
const WIRE = '#565869'
const HEAD = '#9b9daf'

const html = `<!doctype html>
<html><head><meta charset="utf-8"><style>
  html, body { margin: 0; background: transparent; }
  .tile {
    width: 256px; height: 256px; box-sizing: border-box;
    border-radius: 56px; background: #262730;
    border: 2px solid rgba(255,255,255,0.09);
  }
</style></head><body><div class="tile">
<svg width="252" height="252" viewBox="0 0 256 256" fill="none">
  <path d="M64 128 H104 Q128 128 128 104 V76 Q128 68 136 68 H188" stroke="${WIRE}" stroke-width="11" stroke-linecap="round"/>
  <path d="M64 128 H188" stroke="${WIRE}" stroke-width="11" stroke-linecap="round"/>
  <path d="M64 128 H104 Q128 128 128 152 V180 Q128 188 136 188 H188" stroke="${WIRE}" stroke-width="11" stroke-linecap="round"/>
  <circle cx="60" cy="128" r="19" fill="${HEAD}"/>
  <circle cx="192" cy="68" r="21" fill="${PASS}"/>
  <circle cx="192" cy="128" r="21" fill="${HOLD}"/>
  <circle cx="192" cy="188" r="21" fill="${FAIL}"/>
</svg>
</div></body></html>
`

const out = fileURLToPath(new URL('../media/icon.png', import.meta.url))
const page = join(tmpdir(), 'cci-icon.html')
writeFileSync(page, html)

const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const result = spawnSync(chrome, [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  // Keeps the tile's corners transparent instead of compositing them onto white.
  '--default-background-color=00000000',
  '--window-size=256,256',
  `--screenshot=${out}`,
  pathToFileURL(page).href
])
if (result.error) {
  console.error(`Could not run ${chrome}. Set CHROME to a Chrome or Chromium binary.`)
  process.exit(1)
}
console.log(`wrote ${out}`)
