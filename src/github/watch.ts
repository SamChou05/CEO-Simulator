import type { Detail, Item } from './model'

export const watchLimit = 12

export type Signals = {
  state: Item['state'] | 'DRAFT'
  mergeState?: string
  checksState?: string
  reviewDecision?: string
  oid?: string
  baseHash?: string
  checksHash?: string
  checkRunsHash?: string
  failingHash?: string
  limitedRuns?: true
  reviewsHash?: string
}
// Independent of follow-up acknowledgement. Only PR detail can set this marker.
export type ReviewMark = {
  oid: string
  at: number
  checks?: string
  checkRunsHash?: string
  checksState?: string
  reviews?: string
  submissions?: string[]
}
export type Watch = {
  reviewed?: ReviewMark
  kind: Item['kind']
  number: number
  worker: string
  baseline: Signals
  current?: Signals
  observedAt?: number
}

const allowed = {
  mergeState: ['BEHIND', 'BLOCKED', 'CLEAN', 'DIRTY', 'DRAFT', 'HAS_HOOKS', 'UNKNOWN', 'UNSTABLE'],
  checksState: ['ERROR', 'EXPECTED', 'FAILURE', 'PENDING', 'SUCCESS'],
  reviewDecision: ['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'],
}
const fields = Object.keys(allowed) as (keyof typeof allowed)[]
const oidPattern = /^[a-f0-9]{40}$/i
const hashPattern = /^[a-f0-9]{8}$/

function isState(value: unknown, kind: Watch['kind']): value is Signals['state'] {
  return (
    value === 'OPEN' || value === 'CLOSED' || (kind === 'pr' && (value === 'DRAFT' || value === 'MERGED'))
  )
}

// Fingerprint only metadata, never issue descriptions or review text. Sort so
// a different API ordering doesn't look like a new review or check result.
export function fingerprint(rows: (string | undefined)[][]) {
  const data = rows
    .map((row) => JSON.stringify(row))
    .sort()
    .join('\n')
  let hash = 2166136261
  for (let i = 0; i < data.length; i++) hash = Math.imul(hash ^ data.charCodeAt(i), 16777619)
  return (hash >>> 0).toString(16).padStart(8, '0')
}

// A capped list name might be truncated. Only a complete detail can disambiguate it.
export function observedBase(item: Item | Detail) {
  const base = item.base
  if (
    base?.trim() &&
    (base.length < 256 || (base.length === 256 && 'truncated' in item && item.truncated === false))
  )
    return base
}

export const failedCheck = (check: { state: string }) =>
  ['FAILURE', 'ERROR', 'TIMED_OUT', 'STARTUP_FAILURE'].includes(check.state)

function identifiedChecks(item: Detail) {
  const rows = item.checks
  return (
    !!rows?.length &&
    !item.truncated &&
    rows.length <= 20 &&
    rows.every((row) => !!row.id) &&
    new Set(rows.map((row) => row.id)).size === rows.length
  )
}

export function ambiguousChecks(item: Detail) {
  const names = item.checks?.map((row) => row.name) ?? []
  return new Set(names).size !== names.length && !identifiedChecks(item)
}

export function signals(item: Item | Detail, last?: Signals) {
  if (!isState(item.state, item.kind)) throw new Error('Invalid GitHub status.')
  const next: Signals = {
    state: item.kind === 'pr' && item.draft && item.state === 'OPEN' ? 'DRAFT' : item.state,
  }
  if (item.kind === 'issue') return next
  for (const field of fields) {
    const value = item[field]
    if (value && allowed[field].includes(value)) next[field] = value
  }
  if (typeof item.oid === 'string' && oidPattern.test(item.oid)) next.oid = item.oid
  else if (
    !('oid' in item) &&
    !('checks' in item) &&
    item.checksState &&
    last?.oid &&
    item.checksState === last.checksState
  )
    next.oid = last.oid // Legacy list response without a revision.
  const base = observedBase(item)
  if (base) next.baseHash = fingerprint([[base]])
  // List reads omit individual results. Never move their fingerprints to a different head.
  const sameRevision = next.oid === last?.oid && next.baseHash === last?.baseHash
  const keep = sameRevision && last?.checksHash && next.checksState === last.checksState
  const detail = 'checks' in item && item.checks ? item : undefined
  if (detail?.checks) next.checksHash = fingerprint(detail.checks.map((check) => [check.name, check.state]))
  else if (keep) next.checksHash = last.checksHash
  if ('reviews' in item && item.reviews) {
    next.reviewsHash = fingerprint(item.reviews.map((r) => [r.author, r.state, r.oid, r.submittedAt]))
  } else if (sameRevision && last?.reviewsHash && next.reviewDecision === last.reviewDecision)
    next.reviewsHash = last.reviewsHash
  // Preserve the original hash for older watches. A new ID alone does not
  // prove a change unless both observations had complete identities.
  if (detail?.checks && identifiedChecks(detail)) {
    next.checkRunsHash = fingerprint(detail.checks.map((c) => [c.id, c.name, c.state]))
    next.failingHash = fingerprint(detail.checks.filter(failedCheck).map((c) => [c.id]))
  } else if (keep && last.checkRunsHash && next.checksHash === last.checksHash) {
    next.checkRunsHash = last.checkRunsHash
    if (last.failingHash) next.failingHash = last.failingHash
    if (detail || last.limitedRuns) next.limitedRuns = true
  }
  return next
}

function label(value: string) {
  if (value === 'SUCCESS') return 'Passed'
  if (value === 'FAILURE') return 'Failed'
  if (value === 'DIRTY') return 'Conflicts'
  if (value === 'BEHIND') return 'Behind base'
  return value[0] + value.slice(1).toLowerCase().replaceAll('_', ' ')
}

export function differences(from: Signals, to: Signals) {
  const lines: string[] = []
  function status(name: string, a: string | undefined, b: string | undefined, missing = 'Unknown') {
    if (a !== b) lines.push(`${name} · ${a ? label(a) : missing} → ${b ? label(b) : missing}`)
  }
  status('Status', from.state, to.state)
  if (to.state === 'OPEN' || to.state === 'DRAFT') status('Merge', from.mergeState, to.mergeState)
  status('Checks', from.checksState, to.checksState, 'No status')
  status('Review', from.reviewDecision, to.reviewDecision, 'No decision')
  if (from.baseHash && to.baseHash && from.baseHash !== to.baseHash) lines.push('Base branch changed')
  if (from.oid && to.oid && from.oid !== to.oid)
    lines.push(`Head · ${from.oid.slice(0, 8)} → ${to.oid.slice(0, 8)}`)
  if (
    from.checksState === to.checksState &&
    from.checksHash &&
    to.checksHash &&
    from.checksHash !== to.checksHash
  )
    lines.push('Checks · Results changed')
  else if (
    from.checksState === to.checksState &&
    from.checkRunsHash &&
    to.checkRunsHash &&
    from.checkRunsHash !== to.checkRunsHash
  )
    lines.push(
      to.limitedRuns
        ? 'Checks · Earlier run change, current identities unavailable'
        : 'Checks · Runs changed',
    )
  if (
    from.reviewDecision === to.reviewDecision &&
    from.reviewsHash &&
    to.reviewsHash &&
    from.reviewsHash !== to.reviewsHash
  )
    lines.push('Reviews · Feedback changed')
  return lines
}

export function startWatch(item: Detail, worker: string): Watch {
  return { kind: item.kind, number: item.number, worker, baseline: signals(item) }
}

export function refreshWatch(watch: Watch, item: Item | Detail): Watch {
  if (watch.kind !== item.kind || watch.number !== item.number) return watch
  const previous = watch.current ?? watch.baseline
  const current = signals(item, previous)
  if (JSON.stringify(current) === JSON.stringify(previous)) return watch
  if (!watch.current && !differences(watch.baseline, current).length) return { ...watch, baseline: current }
  return { ...watch, current }
}

// Only date an accepted read. Pure comparisons in a detail panel must never
// look like new observations or change the identity of an unchanged watch.
export function observeWatch(watch: Watch, item: Item | Detail, observedAt: number): Watch {
  if (watch.kind !== item.kind || watch.number !== item.number) return watch
  const next = refreshWatch(watch, item)
  const { current, baseline } = next
  if (!current) return next
  // List and partial reads can retain an older check/review fingerprint.
  // Don't refresh its age. A mix of old detail and new status has no single time.
  if (
    item.kind === 'pr' &&
    (!('checks' in item) || !item.checks || !item.reviews || item.truncated || current.limitedRuns)
  ) {
    const detail = (['checksHash', 'checkRunsHash', 'reviewsHash'] as const).some(
      (key) => current[key] && baseline[key] && current[key] !== baseline[key],
    )
    if (detail) return next === watch ? watch : { ...next, observedAt: undefined }
  }
  // Coalesce identical confirmations within the displayed minute.
  const age = observedAt - (watch.observedAt ?? 0)
  if (next === watch && watch.observedAt && age >= 0 && age < 60_000) return watch
  return { ...next, observedAt }
}

export function changes(watch: Watch): string[] {
  if (!watch.current) return []
  const lines = differences(watch.baseline, watch.current)
  if (lines.length) return lines
  // A rollup can cycle back on a list read without confirming the same jobs.
  if (watch.current.limitedRuns || !!watch.current.checkRunsHash !== !!watch.baseline.checkRunsHash)
    return ['Check run comparison unavailable']
  return ['Returned to acknowledged state']
}

export function acknowledgeWatch(watch: Watch): Watch {
  const { current, observedAt, ...rest } = watch
  if (!current) return watch
  if (!current.limitedRuns) return { ...rest, baseline: current }
  // An acknowledgement covers only what the latest detail could verify.
  const { limitedRuns, checkRunsHash, failingHash, ...baseline } = current
  return { ...rest, baseline }
}

function readSignals(value: unknown, kind: Watch['kind']): Signals | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const raw = value as Record<string, unknown>
  if (!isState(raw.state, kind)) return
  const result: Signals = { state: raw.state }
  if (kind === 'issue') return result
  for (const key of fields) {
    const field = raw[key]
    if (field === undefined) continue
    if (typeof field !== 'string' || !allowed[key].includes(field)) return
    result[key] = field
  }
  for (const key of ['oid', 'baseHash', 'checksHash', 'reviewsHash'] as const) {
    const field = raw[key]
    if (field === undefined) continue
    if (typeof field !== 'string' || !(key === 'oid' ? oidPattern : hashPattern).test(field)) return
    result[key] = field
  }
  if (result.checksHash && typeof raw.checkRunsHash === 'string' && hashPattern.test(raw.checkRunsHash)) {
    result.checkRunsHash = raw.checkRunsHash
    if (typeof raw.failingHash === 'string' && hashPattern.test(raw.failingHash))
      result.failingHash = raw.failingHash
    if (raw.limitedRuns === true) result.limitedRuns = true
  }
  return result
}

function readMark(value: ReviewMark | undefined): ReviewMark | undefined {
  if (!value || typeof value.oid !== 'string' || !oidPattern.test(value.oid)) return
  const { oid, at, checks, checksState, reviews, submissions } = value
  if (!Number.isSafeInteger(at) || at < 1 || !Number.isFinite(new Date(at).getTime())) return
  const clean: ReviewMark = { oid, at }
  for (const hash of [checks, reviews]) {
    if (hash !== undefined && (typeof hash !== 'string' || !hashPattern.test(hash))) return
  }
  if (checks || checksState !== undefined) {
    if (!checks || typeof checksState !== 'string' || !allowed.checksState.includes(checksState)) return
    clean.checks = checks
    clean.checksState = checksState
    if (typeof value.checkRunsHash === 'string' && hashPattern.test(value.checkRunsHash))
      clean.checkRunsHash = value.checkRunsHash
  }
  if (reviews) clean.reviews = reviews
  if (submissions !== undefined) {
    if (
      !reviews ||
      !Array.isArray(submissions) ||
      submissions.length > 8 ||
      !submissions.every((id) => typeof id === 'string' && hashPattern.test(id))
    )
      return
    clean.submissions = submissions
  }
  return clean
}

export function decodeWatches(raw: string | null): Watch[] {
  if (!raw || raw.length > 16_384) return []
  let rows: unknown
  try {
    rows = JSON.parse(raw)
  } catch {
    return []
  }
  if (!Array.isArray(rows)) return []
  const result: Watch[] = []
  for (const row of rows) {
    if (!row || (row.kind !== 'issue' && row.kind !== 'pr')) continue
    const { kind, number, worker } = row
    if (!Number.isInteger(number) || number < 1 || number > 2147483647) continue
    if (typeof worker !== 'string' || !/^[\w.:-]{1,128}$/.test(worker)) continue
    if (result.some((watch) => watch.number === number)) continue
    const baseline = readSignals(row.baseline, kind)
    const current = readSignals(row.current, kind)
    if (!baseline || (row.current !== undefined && !current)) continue
    const reviewed = kind === 'pr' && readMark(row.reviewed)
    result.push({
      kind,
      number,
      worker,
      baseline,
      ...(current && { current }),
      ...(current &&
        Number.isSafeInteger(row.observedAt) &&
        row.observedAt > 0 &&
        Number.isFinite(new Date(row.observedAt).getTime()) && { observedAt: row.observedAt }),
      ...(reviewed && { reviewed }),
    })
    if (result.length === watchLimit) break
  }
  return result
}
