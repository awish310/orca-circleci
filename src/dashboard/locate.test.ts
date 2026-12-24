import { assert, test } from 'orca/testing'
import { expandHome, pickFolderWorkspace } from './locate.ts'

test('picks the folder workspace whose path matches', () => {
  const picked = pickFolderWorkspace(
    [
      { id: 'w1', kind: 'worktree', path: '/Users/s/Programming', name: 'web-app' },
      { id: 'w2', kind: 'folder', path: '/Users/s/Programming', name: 'Main agent' }
    ],
    '/Users/s/Programming'
  )
  assert.equal(picked?.id, 'w2')
})

test('ties break on the lowest id, so the same workspace wins every time', () => {
  const rows = [
    { id: 'w9', kind: 'folder', path: '/p', name: 'b' },
    { id: 'w2', kind: 'folder', path: '/p', name: 'a' }
  ]
  assert.equal(pickFolderWorkspace(rows, '/p')?.id, 'w2')
  assert.equal(pickFolderWorkspace([...rows].reverse(), '/p')?.id, 'w2')
})

test('no folder workspace at that path returns null', () => {
  assert.equal(pickFolderWorkspace([{ id: 'w1', kind: 'worktree', path: '/p', name: 'x' }], '/p'), null)
})

test('expandHome replaces a leading tilde only', () => {
  assert.equal(expandHome('~/Programming', '/Users/s'), '/Users/s/Programming')
  assert.equal(expandHome('/tmp/~x', '/Users/s'), '/tmp/~x')
})
