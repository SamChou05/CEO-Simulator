import { useSyncExternalStore } from 'react'
import type { Account } from '../types'
import type { Report } from './Quota'
import { unique } from '../records'

// Browser memory only. Retain the time and whether a main Codex window
// reached 100%. A previous reading never establishes available quota.
type Observation =
  | { name: string; status: 'checking' | 'unknown' }
  | { name: string; status: 'reported'; at: number; until: number; full: boolean }
const reports = new Map<string, Observation>()
const listeners = new Set<() => void>()
let version = 0
function publish() {
  version++
  listeners.forEach((refresh) => refresh())
}
function subscribe(refresh: () => void) {
  listeners.add(refresh)
  return () => {
    listeners.delete(refresh)
  }
}
export function useQuotaUpdates() {
  useSyncExternalStore(subscribe, () => version)
}
export function pruneQuota(accounts?: Account[]) {
  const size = reports.size
  for (const [id, report] of reports) {
    const account = unique(accounts ?? [], id)
    if (!account?.online || !account.signedIn || account.name !== report.name) reports.delete(id)
  }
  if (size !== reports.size) publish()
}

export async function observeQuota({ id, name }: Pick<Account, 'id' | 'name'>, read: () => Promise<Report>) {
  const pending: Observation = { name, status: 'checking' }
  reports.set(id, pending)
  publish()
  let next: Observation = { name, status: 'unknown' }
  try {
    const result = await read()
    if (result.status === 'ok') {
      const { checkedAt, buckets } = result
      const windows = buckets.find((b) => b.label === 'Codex')?.windows
      if (windows?.length && Number.isSafeInteger(checkedAt)) {
        next = {
          name,
          status: 'reported',
          at: checkedAt,
          until: Math.min(checkedAt + 5 * 60_000, ...windows.map((w) => w.resetsAt ?? Infinity)),
          full: windows.some((w) => w.usedPercent === 100),
        }
      }
    }
    return result
  } finally {
    // A later request or disconnect invalidates this response.
    if (reports.get(id) === pending) {
      reports.set(id, next)
      publish()
    }
  }
}

export function observedQuota(account: Account, now: number) {
  const report = reports.get(account.id)
  if (!report || report.name !== account.name) return { text: 'Quota unchecked' }
  if (report.status !== 'reported')
    return {
      skip: true,
      text: report.status === 'checking' ? 'Checking quota…' : 'Quota unknown · refresh in Usage',
    }
  if (now < report.at || now >= report.until)
    return { skip: true, text: 'Quota check expired · refresh in Usage' }
  return {
    text:
      (report.full ? 'Quota window reported 100%' : 'Quota checked') +
      ' at ' +
      new Date(report.at).toLocaleTimeString(),
    skip: report.full,
    until: report.until,
  }
}
