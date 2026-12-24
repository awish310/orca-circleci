export const DASHBOARD_PATH = '.orca-circleci/pipelines.circleci-dashboard'

export type FolderWorkspace = { id: string; kind: string; path: string; name: string }

/** Several transient folder workspaces can share a path; sorting by id keeps the pick stable. */
export function pickFolderWorkspace(
  workspaces: readonly FolderWorkspace[],
  folder: string
): FolderWorkspace | null {
  const matches = workspaces
    .filter((w) => w.kind === 'folder' && w.path === folder)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return matches[0] ?? null
}

export function expandHome(path: string, home: string): string {
  return path === '~' || path.startsWith('~/') ? home + path.slice(1) : path
}
