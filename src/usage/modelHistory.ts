import type { Attempt, Project, Task, Message } from '../types'

export type Totals = { runs: number; tokens?: number | null; partial: boolean }
type Source = { kind: 'task' | 'message'; id: string; title: string; at: number }
type Origin = 'task' | 'peer' | 'requested' | 'message'
export type Selection = { model?: string; effort?: string; origin?: Origin }
export type RunFilter = Selection & { days: 0 | 1 | 7; order: 'tokens' | 'newest' }
export type ModelRun = {
  source: Source
  origin: Origin
  sender?: string
  number: number
  attempt: Attempt
  model: string
  effort: string
}
type Effort = Totals & { name: string; latest: Source }
export type Model = Totals & { name: string; efforts: Map<string, Effort> }

const text = (value?: string) => (typeof value === 'string' ? value.trim() : '')
const totals = (): Totals => ({ runs: 0, partial: false })
const tokens = (n?: number) => (n != null && Number.isSafeInteger(n) && n >= 0 ? n : undefined)
export const validStart = (at: number) => Number.isSafeInteger(at) && at >= 0 && at <= 8_640_000_000_000_000

// A reply that resumes an assignment has a task-owned attempt. Only the
// message's own history proves a dedicated start, even for a task-linked update.
function runOrigin(kind: Source['kind'], row: Task | Message): Origin {
  if (kind === 'task') return 'task'
  if ('separateDeliveryAt' in row && row.separateDeliveryAt != null) return 'requested'
  return 'from' in row && text(row.from) && !row.createdByUser ? 'peer' : 'message'
}

function add(row: Totals, attempt: Attempt) {
  row.runs++
  const meter = attempt.meter
  const n = tokens(meter?.tokens)
  if (n == null) {
    row.partial = true
    return false
  }
  // A sum outside the safe integer range stays unknown.
  if (row.tokens !== null) {
    const sum = (row.tokens ?? 0) + n
    row.tokens = Number.isSafeInteger(sum) ? sum : null
  }
  if (meter?.partial || meter?.timePartial || attempt.status === 'working') row.partial = true
  return true
}

// Task and message histories own attempts. Delivery IDs, deferred messages and
// live worker settings can point back to the same run and are never additional runs.
export function modelHistory({ tasks, messages }: Pick<Project, 'tasks' | 'messages'>, includeRuns = false) {
  const models = new Map<string, Model>()
  const runs: ModelRun[] = []
  const ids = new Map<string, number>()
  const sources = [
    ['task', tasks],
    ['message', messages],
  ] as const
  for (const [, records] of sources) {
    for (const row of records) {
      for (const a of row.attempts ?? []) ids.set(a.id, (ids.get(a.id) ?? 0) + 1)
    }
  }

  let confirmed = 0,
    peerRuns = 0,
    named = 0,
    unconfirmed = 0,
    ambiguous = 0
  for (const [kind, records] of sources) {
    // An ID may be shared by a task and a message, but not by two tasks or two messages.
    const owners = new Map<string, number>()
    for (const row of records) owners.set(row.id, (owners.get(row.id) ?? 0) + 1)
    for (const row of records) {
      const origin = runOrigin(kind, row)
      let number = 0
      for (const a of row.attempts ?? []) {
        number++
        // Settings can be captured before a dispatch fails. A confirmed turn
        // distinguishes these records from attempts that may never have started.
        if (!text(a.turn)) {
          unconfirmed++
          continue
        }
        if (!text(a.id) || ids.get(a.id) !== 1 || !text(row.id) || owners.get(row.id) !== 1) {
          ambiguous++
          continue
        }
        confirmed++
        if (origin === 'peer') peerRuns++
        const name = text(a.settings?.model)
        const level = text(a.settings?.effort)
        if (name) named++
        const key = name ? 'model:' + name : a.settings ? 'omitted' : 'unknown'
        let model = models.get(key)
        if (!model) {
          model = {
            ...totals(),
            name: name || (a.settings ? 'Model unspecified' : 'Settings unknown'),
            efforts: new Map(),
          }
          models.set(key, model)
        }
        const latest: Source = {
          kind,
          id: row.id,
          title: 'title' in row ? row.title : row.text,
          at: a.startedAt,
        }
        let effort = model.efforts.get(level)
        if (!effort) {
          effort = { ...totals(), name: level || (a.settings ? 'Unspecified' : 'Unknown'), latest }
          model.efforts.set(level, effort)
        }
        if (validStart(latest.at) && (!validStart(effort.latest.at) || latest.at > effort.latest.at))
          effort.latest = latest
        if (includeRuns) {
          const sender = origin === 'peer' && 'from' in row ? row.from : undefined
          runs.push({ source: latest, origin, sender, number, attempt: a, model: key, effort: level })
        }
        add(model, a)
        add(effort, a)
      }
    }
  }
  const rows = [...models].sort(([, a], [, b]) => b.runs - a.runs || a.name.localeCompare(b.name))
  return { confirmed, peerRuns, named, unconfirmed, ambiguous, rows, runs }
}

// Filter by the start of the run. Its readings cover the entire recorded
// attempt, so a window must never prorate its tokens or elapsed time.
function matchingRuns(runs: ModelRun[], filter: Omit<RunFilter, 'order'>, now: number) {
  const span = filter.days * 86_400_000
  let wakeAt = Infinity
  let undated = 0
  const matches = runs.filter(({ model, effort, origin, source: { at } }) => {
    if (filter.origin !== undefined && filter.origin !== origin) return false
    if (filter.model !== undefined && filter.model !== model) return false
    if (filter.effort !== undefined && filter.effort !== effort) return false
    if (!span) return true
    if (!validStart(at)) {
      undated++
      return false
    }
    if (at < now - span) return false
    wakeAt = Math.min(wakeAt, at > now ? at : at + span + 1)
    return at <= now
  })
  const summary = totals()
  let reported = 0
  for (const { attempt } of matches) {
    if (add(summary, attempt)) reported++
  }
  return { matches, wakeAt, undated, summary, reported }
}

// Use the same meters and start boundaries as the drilldown without sorting its rows.
export function summarizeRuns(runs: ModelRun[], days: RunFilter['days'], now: number) {
  const { summary, wakeAt, undated } = matchingRuns(runs, { days }, now)
  return { ...summary, wakeAt, undated }
}

export function selectRuns(runs: ModelRun[], filter: RunFilter, now: number) {
  const { matches, wakeAt, summary, reported } = matchingRuns(runs, filter, now)
  matches.sort((a, b) => {
    if (filter.order === 'tokens') {
      const delta = (tokens(b.attempt.meter?.tokens) ?? -1) - (tokens(a.attempt.meter?.tokens) ?? -1)
      if (delta) return delta
    }
    const left = validStart(a.source.at) ? a.source.at : -1
    const right = validStart(b.source.at) ? b.source.at : -1
    return right - left || a.attempt.id.localeCompare(b.attempt.id)
  })
  return { matches, wakeAt, summary, reported }
}
