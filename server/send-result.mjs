import { saveDraft } from './runtime-writes.mjs'
import { createHash } from 'node:crypto'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { assignmentVersion } from './assignment-version.mjs'
import { newTask } from './assignments.mjs'
import { taskEvidence } from './evidence.mjs'
import { id } from './store.mjs'
import { check, required } from './validation.mjs'

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const identifier = (s) =>
  typeof s === 'string' && s.length > 0 && s.length <= 256 && !/[\s\x00-\x1f\x7f]/.test(s)
const stale = 'The completed result changed or is unavailable. Review the source task again.'
const invalid = 'Invalid result handoff. Review the excerpt and recipient again.'
const conflict = 'This handoff no longer matches the original assignment. Review the destination tasks.'

function exact(value, keys) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).length === keys.length &&
      keys.every((key) => Object.hasOwn(value, key)),
    invalid,
  )
}

function one(items, key, message) {
  const matches = items.filter((item) => item.id === key)
  check(matches.length === 1, message)
  return matches[0]
}

// Intent identifies the reviewed operation. Its transport key may change on
// every HTTP retry. Hash only the reviewed fields in a fixed order.
function request(a) {
  exact(a, [
    'type',
    'project',
    'key',
    'intent',
    'source',
    'destination',
    'to',
    'title',
    'expected',
    'review',
    'prior',
  ])
  exact(a.source, ['task', 'worker', 'attempt', 'version', 'digest', 'start', 'end'])
  const { task, worker, attempt, version, digest: result, start, end } = a.source
  check(
    a.type === 'sendResult' &&
      [a.project, a.key, a.intent, a.destination, a.to, task, worker, attempt].every(identifier) &&
      typeof version === 'string' &&
      /^[0-9a-f]{32}$/.test(version) &&
      typeof result === 'string' &&
      /^[0-9a-f]{64}$/.test(result) &&
      Number.isSafeInteger(start) &&
      Number.isSafeInteger(end) &&
      start >= 0 &&
      end > start &&
      typeof a.review === 'boolean' &&
      Array.isArray(a.prior) &&
      a.prior.every((key, i) => identifier(key) && (!i || a.prior[i - 1] < key)),
    invalid,
  )
  required(a.title, 'Goal')
  required(a.expected, 'Expected result')
  check(
    a.title.length <= 500 && a.expected.length <= 2000,
    'Use at most 500 characters for the goal and 2000 for the expected result.',
  )
  const source = { project: a.project, task, worker, attempt, version, digest: result, start, end }
  const hash = digest([source, a.destination, a.to, a.title, a.expected, a.review, a.prior])
  return { source, hash }
}

function replay(projects, destination, a, hash) {
  let receipt
  for (const p of projects) {
    for (const t of p.tasks) {
      const h = t.handoff
      if (h?.source?.project !== a.project || h.intent !== a.intent) continue
      check(!receipt && p === destination && h.hash === hash && h.to === a.to, conflict)
      one(p.tasks, t.id, conflict)
      receipt = { project: p.id, task: t.id }
    }
  }
  return receipt
}

function excerpt(project, source) {
  const t = one(project.tasks, source.task, stale)
  const worker = one(project.workers, source.worker, stale)
  const attempt = one(t.attempts || [], source.attempt, stale)
  check(
    t.status === 'completed' &&
      !t.planOnly &&
      !t.proposal &&
      t.worker === worker.id &&
      attempt === t.attempts.at(-1) &&
      attempt.worker === worker.id &&
      attempt.status === 'completed' &&
      identifier(attempt.turn) &&
      assignmentVersion(t) === source.version &&
      typeof t.result === 'string' &&
      t.result.trim() !== 'Turn completed.' &&
      digest(t.result) === source.digest,
    stale,
  )
  const text = t.result.slice(source.start, source.end)
  check(
    source.end <= t.result.length && text.trim() && text.isWellFormed(),
    'Select a complete, nonempty excerpt.',
  )
  return { worker, attempt, evidence: taskEvidence({ kind: 'result', edited: false, text }) }
}

// Compare existing directories by identity. This follows symlinks and
// respects the volume's actual case rules. An older attempt can refer to
// a checkout that has since disappeared, so retain its normalized path.
function checkoutId(path) {
  const stat = statSync(path, { bigint: true, throwIfNoEntry: false })
  if (!stat) return resolve(path)
  check(stat.isDirectory(), 'Review the project checkouts before sharing.')
  return stat.dev + ':' + stat.ino
}

function checkIsolation(projects, p, worker, attempt, destination, target) {
  check(p.cwd && destination.cwd, 'Both projects need an available checkout.')
  const roots = [p.cwd, worker.cwd, attempt.cwd].filter(Boolean).map(checkoutId)
  check(
    ![destination.cwd, target.cwd].some((path) => path && roots.includes(checkoutId(path))),
    'Choose a different project and checkout for this result.',
  )
  // Worker IDs are project-local. A Codex thread binding is workspace-wide.
  for (const agent of [worker, target]) {
    if (!agent.codex) continue
    const bindings = projects.flatMap((project) => project.workers.filter((w) => w.codex === agent.codex))
    check(
      bindings.length === 1,
      'This Codex thread is linked to more than one agent. Review its project before sharing.',
    )
  }
}

// Called before the ordinary per-project mutation cache. Keep validation,
// replay detection and the destination transaction synchronous.
export function sendResult(coordinator, a) {
  const { source, hash } = request(a)
  const { projects } = coordinator
  const p = one(projects, a.project, stale)
  const destination = one(projects, a.destination, 'Choose an existing destination project.')
  const existing = replay(projects, destination, a, hash)
  if (existing) return existing
  check(p !== destination && !p.demo && !destination.demo, 'Choose two different local projects.')
  // Never let a different project's queue dispatch a result that could
  // disappear from the source on restart. A prior receipt still replays.
  check(!coordinator.runtimeWrites?.hold(p), 'Save pending activity in the source project before sharing.')
  const { worker, attempt, evidence } = excerpt(p, source)
  const target = one(destination.workers, a.to, 'Choose an active destination agent by ID.')
  check(!target.archived && !coordinator.archiving.has(target), 'Choose an active destination agent.')
  checkIsolation(projects, p, worker, attempt, destination, target)

  // Another tab may have sent the same result under a new intent. Include
  // cancelled tasks and remember the original recipient after later edits.
  const prior = destination.tasks
    .filter(
      ({ handoff }) =>
        handoff?.to === target.id &&
        handoff.source?.project === p.id &&
        handoff.source.task === source.task &&
        handoff.source.attempt === source.attempt,
    )
    .map((t) => t.id)
    .sort()
  check(
    prior.length === a.prior.length && prior.every((key, i) => key === a.prior[i]),
    'Prior assignments changed. Review this result’s destination tasks before assigning again.',
  )

  const task = newTask(destination, target, {
    worker: target.id,
    title: a.title,
    expected: a.expected,
    review: a.review,
  })
  task.evidence = evidence
  task.handoff = { source, to: target.id, at: task.at, intent: a.intent, hash }
  const event = {
    id: id(),
    at: task.at,
    worker: target.id,
    kind: 'task',
    ref: task.id,
    text: 'Assigned from a reviewed project result',
  }

  // A standalone assignment has no prerequisites. Stage just the queue
  // append and its receipt, preserving live object identities on rollback.
  const tasks = [...destination.tasks, task]
  const events = [event, ...destination.events].slice(0, 200)
  saveDraft(coordinator, destination, { ...destination, tasks, events }, [event])
  destination.tasks = tasks
  destination.events = events
  coordinator.changed()
  coordinator.pump(destination)
  return { project: destination.id, task: task.id }
}
