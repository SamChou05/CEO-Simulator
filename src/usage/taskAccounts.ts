import { historicalAccount } from '../../server/accounts/usage.mjs'
import type { Account, Attempt, Project, Task, Worker } from '../types'

const valid = (s?: string): s is string => typeof s === 'string' && !!s.trim() && s === s.trim()
export type TaskAttempt = {
  attempt: Attempt
  number: number
  accountId?: string
  implicit: boolean
  confirmed: boolean
}
export type AccountTask = {
  task: Task
  rows: TaskAttempt[]
  skipped: number
  accounts: number
  latest: number
}

// The assignment's current owner may have changed several times. Only the
// original worker can corroborate Relay's implicit Default representation.
// Never backfill an absent account ID from an explicit profile binding.
function identity(a: Attempt, original?: Worker) {
  if (valid(a.accountId)) return { accountId: a.accountId, implicit: false }
  if (
    a.accountId === undefined &&
    original &&
    original.accountId === undefined &&
    valid(original.codex) &&
    !original.codex.startsWith('acct:') &&
    a.settings
  )
    return { accountId: 'default', implicit: true }
  return { implicit: false }
}

function index<T extends { id: string }>(list: T[]) {
  const result = new Map<string, T | undefined>()
  for (const item of list) if (valid(item.id)) result.set(item.id, result.has(item.id) ? undefined : item)
  return result
}

function possibleCrossing({ attempts }: Task) {
  return (
    attempts &&
    attempts.length > 1 &&
    attempts.some((a) => (a.accountId ?? 'default') !== (attempts[0].accountId ?? 'default'))
  )
}

export function crossAccountTasks(
  p: Pick<Project, 'tasks' | 'messages' | 'workers' | 'demo'>,
): AccountTask[] {
  // Skip all indexing for the common single-account history, including
  // retries that use a mix of explicit and implicit Default.
  if (p.demo || !p.tasks.some(possibleCrossing)) return []
  const workers = index(p.workers)
  const tasks = index(p.tasks)
  // Messages can flag a duplicate attempt ID but never contribute a run.
  // Native turn IDs can be identical across accounts.
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const records of [p.tasks, p.messages]) {
    for (const source of records)
      for (const a of source.attempts ?? []) {
        if (seen.has(a.id)) duplicates.add(a.id)
        seen.add(a.id)
      }
  }
  const groups: AccountTask[] = []
  for (const task of p.tasks) {
    if (!tasks.get(task.id) || !task.attempts || !possibleCrossing(task)) continue
    const accounts = new Set<string>()
    const rows: TaskAttempt[] = []
    let latest = 0
    for (const [i, attempt] of task.attempts.entries()) {
      if (!valid(attempt.id) || duplicates.has(attempt.id)) continue
      const origin = identity(attempt, workers.get(attempt.worker))
      if (origin.accountId) accounts.add(origin.accountId)
      if (Number.isSafeInteger(attempt.startedAt)) latest = Math.max(latest, attempt.startedAt)
      rows.push({ attempt, number: i + 1, ...origin, confirmed: valid(attempt.turn) })
    }
    if (accounts.size > 1)
      groups.push({
        task,
        rows,
        accounts: accounts.size,
        skipped: task.attempts.length - rows.length,
        latest,
      })
  }
  return groups.sort((a, b) => b.latest - a.latest)
}

export function taskReadings({ rows, skipped }: AccountTask) {
  let confirmed = 0,
    partial = !!skipped
  let tokens: number | undefined
  for (const row of rows) {
    if (!row.confirmed) {
      partial = true
      continue
    }
    confirmed++
    const { meter, status } = row.attempt
    const n = meter?.tokens
    if (n === undefined || !Number.isSafeInteger(n) || n < 0) {
      partial = true
      continue
    }
    tokens = (tokens ?? 0) + n
    if (meter?.partial || meter?.timePartial || status === 'working' || status === 'interrupted')
      partial = true
  }
  return {
    confirmed,
    partial: partial || !Number.isSafeInteger(tokens),
    tokens: Number.isSafeInteger(tokens) ? tokens : undefined,
  }
}

export function attemptLabels(workers: Worker[], accounts: Account[]) {
  const agents = index(workers)
  const names = index(accounts)
  const repeated = new Set<string>()
  const seen = new Set<string>()
  for (const item of [...workers, ...accounts]) {
    if (seen.has(item.name)) repeated.add(item.name)
    seen.add(item.name)
  }
  function label(item: Worker | Account) {
    return repeated.has(item.name) ? item.name + ' (' + item.id + ')' : item.name
  }
  return ({ attempt, accountId, implicit }: TaskAttempt) => {
    const worker = agents.get(attempt.worker)
    const account = accountId ? names.get(accountId) : undefined
    const historical = accountId && historicalAccount(accountId, attempt, account, worker)
    const agent = worker
      ? label(worker) + (worker.archived ? ' (archived)' : '')
      : 'Agent unavailable' + (valid(attempt.worker) ? ' · ' + attempt.worker : '')
    const name = account
      ? label(account)
      : accountId === 'default'
        ? 'Default'
        : accountId
          ? 'Unavailable · ' + accountId
          : 'Account unknown'
    return { agent, run: worker?.run, account: (historical || name) + (implicit ? ' (implicit)' : '') }
  }
}
