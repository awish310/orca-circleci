import { isFailedWorkflow, type BranchView } from './model.ts'

export type ChipCounts = { holds: number; failures: number }
export type Chip = { text: string; tone: 'neutral' | 'warning' | 'danger'; visible: boolean }

export function countsOf(view: BranchView): ChipCounts {
  return {
    holds: view.workflows.reduce((sum, w) => sum + w.heldJobs.length, 0),
    failures: view.workflows.filter((w) => isFailedWorkflow(w.status)).length
  }
}

export function chipFor(counts: ChipCounts | null): Chip {
  if (!counts) return { text: 'CircleCI', tone: 'neutral', visible: false }

  const { holds, failures } = counts
  if (holds === 0 && failures === 0) return { text: 'CircleCI', tone: 'neutral', visible: true }

  const parts = []
  if (holds > 0) parts.push(`${holds} hold${holds === 1 ? '' : 's'}`)
  if (failures > 0) parts.push(`${failures} failed`)

  return {
    text: `CircleCI · ${parts.join(' · ')}`,
    tone: failures > 0 ? 'danger' : 'warning',
    visible: true
  }
}
