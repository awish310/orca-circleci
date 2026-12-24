import { assert, test } from 'orca/testing'
import { readOriginRemote, slugFromRemote } from './repo.ts'

/** An in-memory filesystem: no disk, no spawning. */
function files(table: Record<string, string>) {
  return async (path: string): Promise<string> => {
    if (!(path in table)) throw new Error(`ENOENT: ${path}`)
    return table[path]
  }
}

const CONFIG_WITH_ORIGIN = `[core]
	repositoryformatversion = 0
[remote "origin"]
	url = git@github.com:acme/web-app.git
	fetch = +refs/heads/*:refs/remotes/origin/*
[branch "master"]
	remote = origin
`

test('slugFromRemote parses an SSH remote', () => {
  assert.equal(slugFromRemote('git@github.com:acme/web-app.git'), 'gh/acme/web-app')
})

test('slugFromRemote parses an HTTPS remote', () => {
  assert.equal(
    slugFromRemote('https://github.com/acme/web-app.git'),
    'gh/acme/web-app'
  )
})

test('slugFromRemote tolerates a missing .git suffix', () => {
  assert.equal(slugFromRemote('https://github.com/acme/web-app'), 'gh/acme/web-app')
})

test('slugFromRemote returns null for a non-GitHub remote', () => {
  assert.equal(slugFromRemote('git@gitlab.com:acme/web-app.git'), null)
})

test('slugFromRemote returns null for an unparseable remote', () => {
  assert.equal(slugFromRemote('not a url'), null)
})

test('readOriginRemote reads a plain repository config', async () => {
  const read = files({ '/repo/.git/config': CONFIG_WITH_ORIGIN })
  assert.equal(await readOriginRemote('/repo', read), 'git@github.com:acme/web-app.git')
})

test('readOriginRemote follows a worktree .git file to the real config', async () => {
  // An Orca worktree's .git is a FILE pointing at the main repo's worktree metadata.
  const read = files({
    '/wt/feature/.git': 'gitdir: /repo/.git/worktrees/feature\n',
    '/repo/.git/config': CONFIG_WITH_ORIGIN
  })
  assert.equal(
    await readOriginRemote('/wt/feature', read),
    'git@github.com:acme/web-app.git'
  )
})

test('readOriginRemote returns null when there is no origin remote', async () => {
  const read = files({ '/repo/.git/config': '[core]\n\trepositoryformatversion = 0\n' })
  assert.equal(await readOriginRemote('/repo', read), null)
})

test('readOriginRemote returns null when the path is not a repository', async () => {
  assert.equal(await readOriginRemote('/nope', files({})), null)
})

test('readOriginRemote picks origin, not another remote declared first', async () => {
  const read = files({
    '/repo/.git/config': `[remote "upstream"]
	url = git@github.com:someone/fork.git
[remote "origin"]
	url = git@github.com:acme/web-app.git
`
  })
  assert.equal(await readOriginRemote('/repo', read), 'git@github.com:acme/web-app.git')
})
