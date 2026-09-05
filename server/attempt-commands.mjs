import { randomUUID } from 'node:crypto'
import { completedAttempt, identifier, timestamp } from './attempt-evidence.mjs'
import { check } from './validation.mjs'

const limit = 50
const outputLimit = 3000
const fields = new Set(['type', 'project', 'key', 'task', 'attempt', 'worker', 'turn'])
const stale = 'This completed attempt is unavailable or ambiguous. Review the task history again.'

export function commandCompleted(c, p, w, { item, threadId, turnId }) {
  const { command, aggregatedOutput, exitCode, id, status } = item
  const text = exitCode === 0 ? 'Command finished' : 'Command ' + status
  const detail = command + '\n' + String(aggregatedOutput ?? '').slice(-outputLimit)
  const r = w.run
  // Preserve legacy activity, but only a confirmed task turn can supply a
  // command receipt. A command may itself contain newlines, so record its
  // exact boundary in the existing detail rather than splitting on a line.
  if (
    threadId !== w.codex ||
    turnId !== r.turn ||
    ![threadId, turnId, id, r.key, r.task].every(identifier) ||
    typeof command !== 'string' ||
    !command.trim()
  )
    return c.activity(p, w.id, 'command', text, id, detail)
  c.observe(p, {
    id: randomUUID(),
    at: Date.now(),
    worker: w.id,
    kind: 'command',
    text,
    ref: id,
    detail,
    commandReceipt: {
      task: r.task,
      attempt: r.key,
      turn: r.turn,
      exitCode: Number.isSafeInteger(exitCode) ? exitCode : null,
      commandLength: command.length,
      truncated: typeof aggregatedOutput !== 'string' || aggregatedOutput.length > outputLimit,
    },
  })
}

function recordedAttempt(p, a) {
  check(
    p &&
      !p.demo &&
      a &&
      typeof a === 'object' &&
      !Array.isArray(a) &&
      Object.keys(a).every((key) => fields.has(key)) &&
      (a.type === undefined || a.type === 'attemptCommands') &&
      (a.project === undefined || a.project === p.id) &&
      [p.id, a.task, a.attempt, a.worker, a.turn].every(identifier),
    'Choose one completed task attempt in a local project.',
  )
  const match = completedAttempt(p, a)
  check(match, stale)
  return match.attempt
}

function receipt(event, scope, attempt) {
  const { id, kind, worker, ref, text, at, detail, commandReceipt: meta } = event
  if (
    !identifier(id) ||
    !identifier(ref) ||
    kind !== 'command' ||
    worker !== scope.worker ||
    !meta ||
    meta.task !== scope.task ||
    meta.attempt !== scope.attempt ||
    meta.turn !== scope.turn ||
    !timestamp(at) ||
    at < attempt.startedAt ||
    at > attempt.endedAt ||
    typeof text !== 'string' ||
    !text.trim() ||
    text === 'Running command' ||
    typeof detail !== 'string'
  )
    return
  const { task, attempt: run, turn, exitCode, commandLength, truncated } = meta
  // commandLength is a JavaScript string offset. The command can include
  // newlines and non-BMP characters. Only the tail after the separator is output.
  if (
    !Number.isSafeInteger(commandLength) ||
    commandLength < 1 ||
    detail[commandLength] !== '\n' ||
    !detail.slice(0, commandLength).trim() ||
    detail.length - commandLength - 1 > outputLimit ||
    (exitCode !== null && !Number.isSafeInteger(exitCode)) ||
    typeof truncated !== 'boolean'
  )
    return
  return {
    id,
    kind,
    worker,
    ref,
    text,
    at,
    detail,
    commandReceipt: { task, attempt: run, turn, exitCode, commandLength, truncated },
  }
}

export function attemptCommands(store, p, a) {
  const recorded = recordedAttempt(p, a)
  const scope = { task: a.task, attempt: a.attempt, worker: a.worker, turn: a.turn }
  const commands = []
  let before = Number.MAX_SAFE_INTEGER
  // Fetch one extra valid row for the continuation flag. Malformed rows
  // must not hide valid receipts farther back in the same turn.
  while (true) {
    const rows = store.commandReceipts(p.id, scope, before, limit + 1)
    for (const row of rows) {
      const command = receipt(JSON.parse(row.event), scope, recorded)
      if (!command) continue
      if (commands.length === limit) return { ...scope, commands, more: true }
      commands.push(command)
    }
    if (rows.length <= limit) return { ...scope, commands, more: false }
    before = rows.at(-1).sequence
  }
}
