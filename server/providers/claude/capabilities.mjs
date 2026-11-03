import { isAbsolute, relative, sep } from 'node:path'
import { accountPattern } from '../../accounts/routing.mjs'
import { pendingStart } from '../../usage/budget.mjs'
import { identifier } from '../../attempt-evidence.mjs'
import { decisionRefs } from '../../decision-gates.mjs'
import { isClaudeModel, supportsSafeMode } from './stream.mjs'

const record = (value) =>
  value != null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
const only = (value, keys) => record(value) && Reflect.ownKeys(value).every((key) => keys.includes(key))
// Internal records can retain undefined fields until their next SQLite reload.
// In contrast the pool and request contracts above accept exact keys only.
const onlyDefined = (row, keys) =>
  Object.keys(row).every((key) => row[key] === undefined || keys.includes(key))
const empty = (value) => Array.isArray(value) && value.length === 0
const absolute = (value) => typeof value === 'string' && isAbsolute(value) && !value.includes('\0')
const bindingFields = 'accountId cwd model effort threadId status version busy retired'.split(' ')

// Fail closed on new task modes without restricting unrelated worker metadata.
const ordinary = [
  ...'id worker title context expected review status at attempts reviewedText claudePatch'.split(' '),
  ...'files deps codeDeps decisionRefs github evidence parent requireCheck planOnly allowOverlap'.split(' '),
]
const unsupported = [
  'tools',
  'dynamicTools',
  'approvalPolicy',
  'approvals',
  'permissionMode',
  'attachments',
  'mode',
  'fast',
]

function current(rows, item) {
  if (!Array.isArray(rows)) return false
  const matches = rows.filter((row) => row?.id === item.id)
  return matches.length === 1 && matches[0] === item
}

function outside(a, b) {
  const rel = relative(a, b)
  return rel === '..' || rel.startsWith('..' + sep)
}
const separate = (root, cwd) => absolute(root) && outside(root, cwd) && outside(cwd, root)

// Coordinator reserves the run before binding. If it has already recorded
// the attempt, only that initial, unsubmitted reservation is admissible.
function initialRun(w, t) {
  const run = w.run
  if (!record(run) || run.task !== t.id || !identifier(run.key)) return false
  if (!onlyDefined(run, ['key', 'task', 'settings', 'goal'])) return false
  if (t.attempts === undefined || empty(t.attempts)) return true
  if (!Array.isArray(t.attempts) || t.attempts.length !== 1) return false
  const [a] = t.attempts
  return (
    a?.id === run.key &&
    a.worker === w.id &&
    a.status === 'working' &&
    !a.turn &&
    !a.recovery &&
    !a.deferred &&
    !a.deliveries &&
    !a.planning &&
    (a.accountId === undefined || a.accountId === w.accountId)
  )
}

// Call before the charging saveDispatch. The pool supplies a live, qualified
// handle and canonical private path. Native UUIDs never cross this boundary.
export function claudeTurnHold(input) {
  if (!only(input, ['project', 'worker', 'task', 'binding', 'request']))
    return 'Choose a Claude Code text assignment.'
  const { project: p, worker: w, task: t, binding: b, request: r } = input
  if (
    !only(b, bindingFields) ||
    !identifier(b.accountId) ||
    !accountPattern.test(b.accountId) ||
    b.accountId === 'default' ||
    b.accountId.startsWith('codex_') ||
    !supportsSafeMode(b.version) ||
    b.status !== 'signed-in'
  )
    return 'Configure a supported Claude Code account and verify its connection.'
  if (
    !record(p) ||
    !record(w) ||
    !record(t) ||
    ![p.id, w.id, t.id].every(identifier) ||
    p.demo ||
    p.paused ||
    p.storageHold ||
    p.activityStale ||
    w.provider !== 'claude' ||
    w.accountId !== b.accountId ||
    w.archived ||
    w.queuePaused ||
    t.worker !== w.id ||
    t.status !== 'working' ||
    !current(p.workers, w) ||
    !current(p.tasks, t) ||
    !initialRun(w, t) ||
    !pendingStart(p, w)
  )
    return 'Choose a new independent assignment on the current Claude Code worker.'
  const prefix = 'acct:' + b.accountId + ':'
  if (
    b.busy !== false ||
    b.retired !== false ||
    !identifier(b.threadId) ||
    !b.threadId.startsWith(prefix) ||
    !/^[A-Za-z0-9_-]+$/.test(b.threadId.slice(prefix.length)) ||
    w.codex !== b.threadId ||
    w.imported ||
    w.forkPoint ||
    w.sessionId !== undefined ||
    p.workers.some((other) => other !== w && other?.codex === w.codex)
  )
    return 'Use only this worker’s idle Claude Code conversation. Imports and recovery are unavailable.'
  if (!only(r, ['cwd', 'prompt']))
    return 'Send only a text prompt and directory. Tools, approvals and attachments are unavailable.'
  if (
    r.cwd !== b.cwd ||
    !absolute(b.cwd) ||
    (w.cwd !== undefined && w.cwd !== b.cwd) ||
    !separate(p.cwd, b.cwd) ||
    p.workers.some((other) => other !== w && other?.cwd && !separate(other.cwd, b.cwd))
  )
    return 'Use the isolated Claude Code directory, separate from project checkouts.'
  if (
    w.lead ||
    w.receiveDelegation !== false ||
    t.parent ||
    t.delegation ||
    t.delegatedByLead ||
    t.checkAfterDelegation ||
    p.tasks.some((other) => other?.parent === t.id)
  )
    return 'Claude Code text assignments cannot lead or participate in delegation.'
  if (p.effortPolicy !== undefined && p.effortPolicy !== 'off')
    return 'Claude Code cannot verify the project’s role effort policy.'
  if (
    !isClaudeModel(b.model) ||
    w.model !== b.model ||
    w.effortHold ||
    !['medium', 'high'].includes(b.effort) ||
    w.effort !== b.effort ||
    [w.run.settings, t.attempts?.[0]?.settings].some(
      (s) =>
        s !== undefined && (!only(s, ['model', 'effort']) || s.model !== b.model || s.effort !== b.effort),
    )
  )
    return 'Set the worker’s model and Medium or High effort to match the Claude Code account.'
  if (t.files || t.evidence || t.github || t.requireCheck || !empty(t.codeDeps) || !empty(t.deps))
    return 'Claude Code text assignments cannot use files, references, required checks or task dependencies.'
  if (
    typeof t.title !== 'string' ||
    !t.title.trim() ||
    [t.context, t.expected].some((value) => value !== undefined && typeof value !== 'string') ||
    (t.review !== undefined && typeof t.review !== 'boolean') ||
    !onlyDefined(t, ordinary) ||
    t.planOnly ||
    t.allowOverlap ||
    unsupported.some((key) => w[key]) ||
    !Array.isArray(p.issues) ||
    p.issues.some((i) => !i?.closed && (i?.worker === w.id || i?.task === t.id)) ||
    !Array.isArray(p.messages) ||
    p.messages.some((m) => m?.to === w.id && !m.dismissed && m.state === 'sent')
  )
    return 'Only independent text tasks without tools, approvals or pending deliveries are supported.'
  try {
    decisionRefs(p, t.decisionRefs)
  } catch {
    return 'Review the required decisions before starting this assignment.'
  }
  if (
    typeof r.prompt !== 'string' ||
    r.prompt.length > 65_536 ||
    !r.prompt.trim() ||
    !r.prompt.isWellFormed() ||
    r.prompt.includes('\0') ||
    Buffer.byteLength(r.prompt) > 65_536
  )
    return 'Provide a nonempty UTF-8 text prompt of at most 64 KiB.'
}
