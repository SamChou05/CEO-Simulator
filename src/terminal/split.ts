import { unique } from '../records'
import type { RunningShell, Session } from './useTerminal'

export type SplitTarget = {
  id: string
  openedAt: number
  label: string
  root: string
  cwd: string
}

export function sessionLabel(items: Session[], item: Session) {
  if (!item.action) return item.title + ' ' + (items.indexOf(item) + 1)
  const namesakes = items.filter((s) => s.title === item.title)
  return namesakes.length > 1 ? item.title + ' · ' + (namesakes.indexOf(item) + 1) : item.title
}

// The project list also contains other checkouts. Require a unique match
// in both lists before offering a split and again on the second socket.
export function splitTarget(
  items: Session[],
  running: RunningShell[],
  id: string,
  root: string,
  cwd: string,
) {
  const item = unique(items, id)
  const live = unique(running, id)
  if (
    !item ||
    item.exit !== null ||
    item.stopping !== false ||
    !Number.isSafeInteger(item.openedAt) ||
    !live ||
    live.stopping !== false ||
    live.cwd !== cwd ||
    live.openedAt !== item.openedAt
  )
    return
  return { id, openedAt: item.openedAt, label: sessionLabel(items, item), root, cwd }
}
