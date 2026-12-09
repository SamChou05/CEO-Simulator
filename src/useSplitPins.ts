import { useMemo } from 'react'
import { useLocalText } from './localDrafts'
import { uniqueById } from './records'
import { turnAccount } from './work/threadAccount'
import type { Account, Project, Worker } from './types'

export type SplitPair = readonly [Worker, Worker]
export const splitPinLimit = 6

// A pin is just two addresses. Rebuild the labels, locations, thread
// handles and all conversation state from the current project.
const address = (w: Worker) => [w.id, w.provider ?? 'codex', w.accountId ?? 'default']
const matches = (pair: SplitPair, a: Worker, b: Worker) => pair.includes(a) && pair.includes(b)

function available(p: Project, w: Worker, accounts: Account[]) {
  if (p.activityStale || p.storageHold || w.archived || w.id.length > 256 || w.id.trim() !== w.id)
    return false
  if (p.demo) return (w.provider ?? 'codex') === 'codex' && (w.accountId ?? 'default') === 'default'
  const { profile } = turnAccount(w, accounts)
  return !!profile && !profile.accountChanged
}

function read(raw: string, p: Project, accounts: Account[]): SplitPair[] {
  if (!raw || raw.length > 32768) return []
  try {
    const rows = JSON.parse(raw)
    if (!Array.isArray(rows)) return []
    const workers = new Map(uniqueById(p.workers).map((w) => [JSON.stringify(address(w)), w]))
    const pairs: SplitPair[] = []
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 2) continue
      const [a, b] = row.map((ref) => workers.get(JSON.stringify(ref)))
      if (!a || !b || a === b || !available(p, a, accounts) || !available(p, b, accounts)) continue
      if (!pairs.some((pair) => matches(pair, a, b))) pairs.push([a, b])
      if (pairs.length === splitPinLimit) break
    }
    return pairs
  } catch {
    return []
  }
}

export function useSplitPins(p: Project, accounts: Account[] = []) {
  const store = useLocalText('relay:split-pins:v1:' + JSON.stringify([p.id, !!p.demo]))
  const pairs = useMemo(() => read(store.text, p, accounts), [store.text, p, accounts])
  const pinned = (a: Worker, b: Worker) => pairs.some((pair) => matches(pair, a, b))
  const ready = (pair: SplitPair) => pair.every((w) => available(p, w, accounts))
  function toggle(pair: SplitPair) {
    if (!ready(pair)) return
    // Count only usable pairs. Prune broken links on the next intentional edit.
    const next = pinned(...pair) ? pairs.filter((other) => !matches(other, ...pair)) : [pair, ...pairs]
    if (next.length > splitPinLimit) return
    store.setText(next.length ? JSON.stringify(next.map((row) => row.map(address))) : '')
  }
  return { pairs, pinned, ready, toggle, temporary: store.temporary }
}
