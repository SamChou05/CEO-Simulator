import { unique } from './records'
import type { Panel, Project, Snapshot, Worker } from './types'

function address(p: Project, w: Worker) {
  return [p.id, !!p.demo, p.cwd, w.id, w.provider ?? 'codex', w.accountId ?? 'default']
}

export function splitChats(p: Project, left: Worker, right: Worker): Panel {
  return {
    kind: 'splitChats',
    split: { left: left.id, right: right.id, address: JSON.stringify([address(p, left), address(p, right)]) },
  }
}

export function resolveSplit(p: Project, panel: Panel, snapshot?: Snapshot) {
  if (snapshot && unique(snapshot.projects, p.id) !== p) return
  const a = unique(p.workers, panel.split?.left)
  const b = unique(p.workers, panel.split?.right)
  if (!a || !b || a === b || a.archived || b.archived) return
  if (splitChats(p, a, b).split?.address !== panel.split?.address) return
  return [a, b] as const
}
