import { assert, test } from 'orca/testing'
import { STYLE } from './style.ts'

test('no status rule uses a fill-role token as a text colour', () => {
  // --orca-accent is "Hover and selected fills", paired with --orca-accent-foreground for text;
  // used bare as `color:` it renders at near-background contrast.
  assert.doesNotMatch(STYLE, /color:\s*var\(--orca-accent\)/)
})

test('the toolbar sticks, and the column header stacks under it rather than at the top', () => {
  assert.match(STYLE, /\.cci-toolbar\s*\{[^}]*position:\s*sticky/)
  // Both are sticky; pinning the header to 0 too would slide it under the toolbar and lose it.
  assert.match(STYLE, /\.cci-table th\s*\{[^}]*top:\s*var\(--cci-toolbar-h\)/)
  assert.match(STYLE, /--cci-toolbar-h:/)
})
