export type ReadFile = (path: string) => Promise<string>

const GITHUB_REMOTE = /^(?:git@github\.com:|(?:ssh|https?):\/\/(?:[^@]*@)?github\.com\/)(.+?)(?:\.git)?$/

/** `git@github.com:acme/web-app.git` -> `gh/acme/web-app`. Null for anything else. */
export function slugFromRemote(remoteUrl: string): string | null {
  const match = GITHUB_REMOTE.exec(remoteUrl.trim())
  if (!match) return null
  const path = match[1].replace(/\/+$/, '')
  if (path.split('/').length !== 2) return null
  return `gh/${path}`
}

/**
 * A worktree's `.git` is a file pointing at the main repo's metadata, so the remote lives two
 * levels up from where the worktree sits. Parsing the config beats spawning git.
 */
export async function readOriginRemote(
  repoPath: string,
  readFile: ReadFile
): Promise<string | null> {
  const config = await readConfig(repoPath, readFile)
  if (config === null) return null

  let inOrigin = false
  for (const line of config.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.startsWith('[')) {
      inOrigin = /^\[remote\s+"origin"\]$/.test(trimmed)
      continue
    }
    if (!inOrigin) continue
    const url = /^url\s*=\s*(.+)$/.exec(trimmed)
    if (url) return url[1].trim()
  }
  return null
}

async function readConfig(repoPath: string, readFile: ReadFile): Promise<string | null> {
  try {
    return await readFile(`${repoPath}/.git/config`)
  } catch {
    // Not a plain repo — it may be a worktree whose .git is a file.
  }

  try {
    const pointer = await readFile(`${repoPath}/.git`)
    const gitDir = /^gitdir:\s*(.+)$/m.exec(pointer)?.[1]?.trim()
    if (!gitDir) return null
    const mainGitDir = gitDir.replace(/\/worktrees\/[^/]+\/?$/, '')
    return await readFile(`${mainGitDir}/config`)
  } catch {
    return null
  }
}
