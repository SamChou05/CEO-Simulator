import { attemptConflicts } from './attemptIdentities.mjs'
import { identifier } from '../../server/attempt-evidence.mjs'
import { addBreakdown } from '../../server/usage/t3code/codex.mjs'

const valid = (value) => typeof value === 'string' && !!value.trim() && value === value.trim()
const count = (value) => Number.isSafeInteger(value) && value >= 0
const attempts = (record) => (Array.isArray(record?.attempts) ? record.attempts : [])

function index(records) {
  const byId = new Map()
  for (const row of records) if (valid(row?.id)) byId.set(row.id, byId.has(row.id) ? undefined : row)
  return byId
}

function taskRoot(tasks, id) {
  const seen = new Set()
  while (!seen.has(id)) {
    seen.add(id)
    const task = tasks.get(id)
    if (!task) return
    if (task.parent == null || task.parent === '') return 'task:' + id
    id = task.parent
  }
}

// Reverse the charge links from usage/budget. Captured standalone roots also
// override the sender's current work. Only old replies need the question chain.
function sources(root, tasks, messages, byTask) {
  const byMessage = index(messages)
  const children = new Map()
  function link(parent, key, unique) {
    if (!children.has(parent)) children.set(parent, [])
    children.get(parent).push({ key, unique })
  }
  for (const t of tasks) {
    if (valid(t?.parent)) link('task:' + t.parent, 'task:' + t.id, byTask.get(t.id) === t)
  }
  for (const m of messages) {
    if (!m) continue
    const key = 'message:' + m.id
    const unique = byMessage.get(m.id) === m
    if (m.usageRoot != null) {
      if (m.usageRoot === root) link(root, key, unique)
    } else if (valid(m.resume)) link('task:' + m.resume, key, unique)
    else if (valid(m.replyTo) && byMessage.has(m.replyTo)) link('message:' + m.replyTo, key, unique)
    else if (valid(m.task)) link('task:' + m.task, key, unique && !m.replyTo)
  }

  // Keep ambiguous branches marked through their descendants. Never follow
  // prerequisites, chat, activity, senderAttempt or delivery references.
  const included = new Map([[root, true]])
  for (const [parent, known] of included) {
    for (const { key, unique } of children.get(parent) ?? []) {
      if (!included.has(key)) included.set(key, known && unique)
    }
  }
  return included
}

// The original worker can corroborate legacy implicit Default, never an
// assignment's new owner or current model. Match taskAccounts.ts.
function origin(attempt, worker) {
  const implicit =
    attempt.accountId === undefined &&
    worker?.accountId === undefined &&
    valid(worker?.codex) &&
    !worker.codex.startsWith('acct:') &&
    !!attempt.settings
  return {
    accountId: implicit ? 'default' : valid(attempt.accountId) ? attempt.accountId : undefined,
    implicit,
  }
}

// Some increments have only a total. Include just the classified portion,
// applying the same subset checks as the persisted meters.
function addDetail(mix, tokens, detail) {
  if (detail === undefined) return true
  if (!count(detail?.inputTokens) || !count(detail.outputTokens)) return false
  const covered = detail.inputTokens + detail.outputTokens
  if (!count(covered) || covered > tokens) return false
  const prior = mix.breakdown
  addBreakdown(mix, covered, detail, undefined, undefined, true)
  return mix.breakdown !== prior
}

/**
 * @typedef {object} GoalUsageRow
 * @property {'task' | 'message'} kind
 * @property {string} id
 * @property {number} number
 * @property {import('../types').Attempt} attempt
 * @property {string | undefined} accountId
 * @property {boolean} implicit
 * @property {boolean} confirmed
 * @property {number | undefined} tokens
 * @property {boolean} partial
 */

/**
 * Report only recorded attempts for the enclosing lifetime task budget.
 * A missing total is unknown. Breakdown can cover fewer tokens than the
 * total; cached input and reasoning output are already included.
 * @param {import('../types').Project & {usage?: import('./Usage').UsageSnapshot}} project
 * @param {string} taskId
 */
export function goalUsage(project, taskId) {
  if (project.demo || !valid(taskId)) return
  const { tasks, messages = [], workers = [] } = project
  const byTask = index(tasks)
  const root = taskRoot(byTask, taskId)
  if (!root) return
  const scope = sources(root, tasks, messages, byTask)
  const byWorker = index(workers)
  const records = [
    ['task', tasks],
    ['message', messages],
  ]
  const ambiguousAttempt = attemptConflicts(tasks, messages, byWorker)
  const ledger = project.usage?.roots
  const buckets = Array.isArray(ledger) ? ledger.filter((r) => r.root === root) : [ledger?.[root]]
  const starts = buckets.length === 1 && count(buckets[0]?.total) ? buckets[0].total : undefined
  /** @type {GoalUsageRow[]} */
  const rows = []
  /** @type {{breakdown?: import('../types').TokenBreakdown}} */
  const mix = {}
  let missing = false
  let confirmed = 0,
    reported = 0,
    ambiguous = 0,
    sum = 0
  for (const [kind, list] of records)
    for (const record of list) {
      if (!record) continue
      const key = kind + ':' + record.id
      if (!scope.has(key)) continue
      const history = attempts(record)
      if (
        (record.attempts != null && !Array.isArray(record.attempts)) ||
        (!history.length && kind === 'task' && ['completed', 'interrupted'].includes(record.status))
      )
        missing = true
      for (const [i, attempt] of history.entries()) {
        const started = valid(attempt?.turn)
        if (!scope.get(key) || !identifier(attempt?.worker) || ambiguousAttempt(attempt)) {
          ambiguous++
          continue
        }
        const { meter, status } = attempt
        const tokens = started && count(meter?.tokens) ? meter.tokens : undefined
        const validDetail = tokens !== undefined && addDetail(mix, tokens, meter.breakdown)
        const partial =
          !validDetail ||
          (meter.partial !== undefined && meter.partial !== false) ||
          (meter.timePartial !== undefined && meter.timePartial !== false) ||
          status === 'working' ||
          status === 'interrupted'
        rows.push({
          kind,
          id: record.id,
          number: i + 1,
          attempt,
          ...origin(attempt, byWorker.get(attempt.worker)),
          confirmed: started,
          tokens,
          partial,
        })
        if (started) confirmed++
        if (tokens === undefined) continue
        reported++
        sum += tokens
      }
    }
  const tokens = reported && count(sum) ? sum : undefined
  const partial =
    missing || tokens === undefined || ambiguous > 0 || starts !== confirmed || rows.some((r) => r.partial)
  return {
    root,
    starts,
    confirmed,
    reported,
    unconfirmed: rows.length - confirmed,
    ambiguous,
    tokens,
    partial,
    breakdown: tokens == null ? undefined : mix.breakdown,
    rows,
  }
}
