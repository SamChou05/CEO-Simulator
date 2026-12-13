import { useSyncExternalStore } from 'react'
import type { Account } from '../types'
import type { Report } from './Quota'
import { unique } from '../records'

// Browser memory only. A disconnected profile retains just a requirement
// to check again. Neither its readings nor any pending request survive.
type Observation =
  | { status: 'refresh' }
  | { name: string; status: 'checking' | 'unknown' }
  | { name: string; status: 'reported'; at: number; until: number; full: boolean; additionalFull: boolean }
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
// Older snapshots have only Codex. A different provider can reuse the
// profile id and label without owning a pending or completed observation.
export function codexQuotaProfile({ provider = 'codex' }: Account) {
  return provider === 'codex'
}
export function pruneQuota(accounts?: Account[]) {
  let changed = false
  for (const [id, report] of reports) {
    if (report.status === 'refresh') continue
    const account = unique(accounts ?? [], id)
    if (
      !account?.online ||
      !account.signedIn ||
      account.name !== report.name ||
      !codexQuotaProfile(account)
    ) {
      reports.set(id, { status: 'refresh' })
      changed = true
    }
  }
  if (changed) publish()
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
      const main = buckets.find((b) => b.label === 'Codex')?.windows ?? []
      // The host intentionally removes bucket identifiers. An exhausted
      // additional limit may apply to this model, even with a healthy main window.
      const additionalFull = buckets.some(
        (b) => b.label !== 'Codex' && b.windows.some((w) => w.usedPercent === 100),
      )
      if ((main.length || additionalFull) && Number.isSafeInteger(checkedAt)) {
        next = {
          name,
          status: 'reported',
          at: checkedAt,
          until: Math.min(
            checkedAt + 5 * 60_000,
            ...buckets.flatMap((b) => b.windows.map((w) => w.resetsAt ?? Infinity)),
          ),
          full: main.some((w) => w.usedPercent === 100),
          additionalFull,
        }
      }
    }
    return reports.get(id) === pending ? result : { status: 'unavailable' as const }
  } finally {
    // A later request or disconnect invalidates this response.
    if (reports.get(id) === pending) {
      reports.set(id, next)
      publish()
    }
  }
}

export function observedQuota(account: Account, now: number) {
  if (!codexQuotaProfile(account)) return { skip: true, text: 'Codex quota unavailable' }
  const report = reports.get(account.id)
  if (!report) return { text: 'Quota unchecked' }
  if (report.status === 'refresh' || report.name !== account.name)
    return { skip: true, text: 'Quota needs a new check in Usage' }
  if (report.status !== 'reported')
    return {
      skip: true,
      text: report.status === 'checking' ? 'Checking quota…' : 'Quota unknown · refresh in Usage',
    }
  if (now < report.at || now >= report.until)
    return { skip: true, text: 'Quota check expired · refresh in Usage' }
  const time = new Date(report.at).toLocaleTimeString()
  const main = report.full ? 'Quota window reported 100% at ' + time : 'Quota checked at ' + time
  return {
    text: report.additionalFull
      ? (report.full ? main + ' · ' : '') +
        'Additional limit reported 100% · applicability unknown · refresh in Usage'
      : main,
    skip: report.full || report.additionalFull,
    until: report.until,
  }
}
