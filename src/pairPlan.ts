import { unique } from './records'
import type { Panel, Project, Worker } from './types'

export type PairPlan = { from: string; to: string; separate: boolean; address: string }

export const pairDraftKey = (pair: PairPlan) => 'relay:missions:pair:' + pair.address

// The line featured on the Map may reverse after another message. Revisit the
// same draft in either direction, but never across accounts or checkouts.
export function pairPlan(p: Project, from: string, to: string): Panel | undefined {
  const builder = unique(p.workers, from)
  const reviewer = unique(p.workers, to)
  if (!builder || !reviewer || builder === reviewer || p.activityStale || p.storageHold) return
  if ([builder, reviewer].some((w) => w.archived || w.provider === 'claude' || w.threadAccountMismatch))
    return
  const address = (w: Worker) => [w.id, w.accountId ?? 'default', w.cwd || p.cwd, w.branch || p.branch]
  const parties = from < to ? [address(builder), address(reviewer)] : [address(reviewer), address(builder)]
  return {
    kind: 'missions',
    tab: 'plan',
    pairPlan: {
      from,
      to,
      separate: !p.demo && (builder.cwd || p.cwd) !== (reviewer.cwd || p.cwd),
      address: JSON.stringify([p.id, !!p.demo, p.cwd, parties]),
    },
  }
}
