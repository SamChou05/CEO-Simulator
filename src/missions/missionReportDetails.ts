import { workGate } from '../attention/workGate.mjs'
import { blocksWorker, statuses } from '../model'
import type { CheckRun } from '../checks/types'
import type { Project, Revision, Task, Worker } from '../types'

// Progress hints can contain issue text, checkout paths, prompts and responses.
// Share only categories derived from structured state, never the hints themselves.
const gates = new Map(
  Object.entries({
    permission: 'Permission needed',
    input: 'Input requested',
    overlap: 'File overlap needs review',
    stop: 'Stop request needs review',
    delivery: 'Message delivery needs review',
    approval: 'Approval needed',
    review: 'Result review pending',
    question: 'Waiting for an answer',
    budget: 'Turn limit reached',
    exchange: 'Exchange paused',
    check: 'Project check needs review',
    effort: 'Reasoning settings need review',
    'decision change': 'Decision changed',
    dependency: 'Prerequisite needs review',
  }),
)
const states = new Map(Object.entries({ ...statuses, blocked: 'Blocked' }))
export const stageStatus = (task: Task) => states.get(task.status) ?? 'Unknown'

export function stageWait(
  p: Project,
  t: Task,
  owner: Worker | undefined,
  offline: boolean,
  numbers: Map<string, number>,
) {
  if (t.status === 'completed' || t.status === 'cancelled') return
  const gate = workGate(p, t)
  if (gate) {
    const reason = gates.get(gate.issue.kind) ?? 'Inbox decision pending'
    if (gate.direct) return reason
    const number = numbers.get(gate.task)
    return (number ? 'Prerequisite stage ' + number : 'Prerequisite') + ' · ' + reason
  }
  if (t.status === 'working' || t.status === 'idle' || !states.has(t.status)) return
  if (t.status === 'blocked' || t.status === 'interrupted' || t.status === 'failed')
    return 'Review the last turn'
  if (!owner || owner.archived) return 'Agent unavailable'
  if (t.delegatedWait) return 'Shared files in use'
  if (t.waitReason) return 'Checkout or prerequisite needs review'
  if (owner.run?.checking && owner.run.task === t.id) return 'Verifying code prerequisites'
  if (t.status === 'waiting') {
    const deps = new Set(Array.isArray(t.deps) ? t.deps : [])
    for (const other of p.tasks) {
      if (!deps.has(other.id)) continue
      if (other.status === 'completed' || (other.status === 'cancelled' && other.parent === t.id))
        deps.delete(other.id)
      else if (other.status === 'cancelled') return 'Cancelled prerequisite'
    }
    if (deps.size) {
      const internal = [...numbers]
        .filter(([id]) => deps.has(id))
        .map(([, index]) => index)
        .slice(0, 5)
      if (!internal.length) return 'Waiting for prerequisites'
      const more = deps.size - internal.length
      return (
        'Waiting for ' +
        (internal.length === 1 ? 'stage ' : 'stages ') +
        internal.join(', ') +
        (more ? ' and ' + more + ' more' : '')
      )
    }
    const last = Array.isArray(t.checkRuns) && t.checkRuns.at(-1)
    if (t.requireCheck && (t.checkReason || !last || last.status !== 'passed'))
      return 'Waiting for a project check'
  }
  if (
    p.messages.some(
      (m) =>
        m.task === t.id &&
        m.from === t.worker &&
        m.kind === 'question' &&
        !m.dismissed &&
        m.state !== 'acted',
    )
  )
    return 'Waiting for a reply'
  if (owner.queuePaused) return 'Agent queue paused'
  if (p.paused) return 'Project queue paused'
  if (offline) return 'Connection unavailable'
  const first = p.tasks.find((task) => task.worker === t.worker && task.status === 'queued')
  if (
    first === t &&
    p.issues.some((i) => !i.task && i.worker === t.worker && i.kind !== 'budget' && blocksWorker(i))
  )
    return 'Agent has a pending request'
  const waits = (p as Project & { usage?: { waits?: { kind: string; task?: string; worker: string }[] } })
    .usage?.waits
  if (
    t.status === 'queued' &&
    Array.isArray(waits) &&
    waits.some((w) => w?.kind === 'capacity' && w.task === t.id && w.worker === t.worker)
  )
    return 'Waiting for capacity'
  if (
    owner.run ||
    (first && t.status === 'queued' && t !== first) ||
    p.tasks.some(
      (task) => task !== t && task.worker === t.worker && ['working', 'blocked'].includes(task.status),
    )
  )
    return 'Earlier work in the agent queue'
  return t.status === 'waiting' ? 'Waiting for scheduling' : 'Awaiting an available turn'
}

const checks = new Map(
  Object.entries({
    running: 'Running',
    passed: 'Passed',
    failed: 'Failed',
    timedOut: 'Timed out',
    cancelled: 'Cancelled',
    stale: 'Stale',
    interrupted: 'Interrupted',
  }),
)

function revision(value?: string) {
  if (typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)) return value.slice(0, 12)
}

function observation(label: string, record?: Revision) {
  const sha = revision(record?.revision)
  return sha ? label + ' ' + sha + (record?.dirty === true ? ' (uncommitted changes)' : '') : ''
}

function checkStatus(run: CheckRun) {
  const sha = revision(run.revision)
  return (checks.get(run.status) ?? 'Unknown') + (sha ? ' at ' + sha : '')
}

// An observed revision describes a checkout. A historical check describes
// that run only, even if the assignment has since changed owners or branches.
export function stageHistory(task: Task) {
  const lines: string[] = []
  const attempts = Array.isArray(task.attempts) ? task.attempts : []
  const latest = attempts.at(-1)
  if (latest) {
    const status = states.get(latest.status) ?? 'Unknown'
    const prior = latest.worker !== task.worker ? ' · Previous owner' : ''
    lines.push('Attempt ' + attempts.length + ' · ' + status + prior)
    const observations = [observation('before', latest.before), observation('after', latest.after)].filter(
      Boolean,
    )
    if (observations.length)
      lines.push('Checkout · ' + observations.join(' · ') + (latest.concurrent ? ' · Concurrent work' : ''))
  }
  const runs = Array.isArray(task.checkRuns) ? task.checkRuns : []
  const check = runs.at(-1)
  const linked = latest?.checkRunId && runs.filter((r) => r?.id === latest.checkRunId)
  const match = linked && linked.length === 1 && linked[0].worker === latest.worker ? linked[0] : undefined
  if (match) lines.push('Attempt check · ' + checkStatus(match))
  if (check && check !== match)
    lines.push(
      'Latest check · ' + checkStatus(check) + (check.worker !== task.worker ? ' · Previous owner' : ''),
    )
  if (task.requireCheck && !check) lines.push('Project check required')
  return lines
}
