type TraceEvent = {
  kind: string
  at: number
  tool?: string
  count?: number
  item?: string
  revision?: number
}
export type Run = {
  id: string
  provider: string
  model?: string
  tokens?: number
  truncated?: boolean
  operation: string
  coverage: 'summary' | 'events'
  status: string
  startedAt: number
  endedAt: number | null
  events: TraceEvent[]
  project?: string
  task?: string
  worker?: string
  parent?: string
}
export type Snapshot = { space: string; revision: number; enabled: boolean; days: number; runs: Run[] }
export type Change =
  | { action: 'settings'; enabled: boolean; days: number; expected: number }
  | { action: 'forget'; id: string; expected: number }

export const retention = [7, 30, 90]
const date = (n: number) => Number.isSafeInteger(n) && Number.isFinite(new Date(n).getTime())
const text = (value: string) => typeof value === 'string' && !!value
const optional = (value?: string) => value === undefined || text(value)

function validRun(run: Run) {
  return (
    text(run.id) &&
    run.id !== '*' &&
    text(run.provider) &&
    text(run.operation) &&
    ['running', 'succeeded', 'failed', 'interrupted', 'rejected', 'cancelled'].includes(run.status) &&
    ['summary', 'events'].includes(run.coverage) &&
    [run.project, run.task, run.worker, run.parent, run.model].every(optional) &&
    (run.tokens === undefined || Number.isSafeInteger(run.tokens)) &&
    (run.truncated === undefined || typeof run.truncated === 'boolean') &&
    date(run.startedAt) &&
    (run.endedAt === null || date(run.endedAt)) &&
    Array.isArray(run.events) &&
    run.events.every(
      (event) =>
        date(event.at) &&
        text(event.kind) &&
        optional(event.tool) &&
        optional(event.item) &&
        (event.revision === undefined || Number.isSafeInteger(event.revision)) &&
        (event.count === undefined || Number.isSafeInteger(event.count)),
    )
  )
}

// Never present an ambiguous response as confirmation that recording stopped or data was deleted.
export function verified(result: Snapshot, space: string, action: Change | { action: 'inspect' }) {
  if (
    result?.space !== space ||
    !retention.includes(result.days) ||
    typeof result.enabled !== 'boolean' ||
    !Number.isSafeInteger(result.revision) ||
    result.revision < 0 ||
    !Array.isArray(result.runs) ||
    !result.runs.every(validRun) ||
    new Set(result.runs.map((run) => run.id)).size !== result.runs.length
  )
    return false
  if (action.action === 'inspect') return true
  if (result.revision <= action.expected) return false
  if (action.action === 'settings') return action.days === result.days && action.enabled === result.enabled
  return !result.runs.some((run) => action.id === '*' || run.id === action.id)
}
