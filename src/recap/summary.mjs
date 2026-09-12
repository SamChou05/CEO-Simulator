import { isPermission, threadKey } from '../attention/signals.mjs'

/** @typedef {import('../types').Project} Project */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {import('../types').Task} Task */
/** @typedef {import('../types').Issue} Issue */
/** @typedef {import('../types').Attempt} Attempt */
/** @typedef {{key:string, label:string, title:string, panel:Panel, worker?:string, at?:number, detail?:string}} RecapRow */
/** @typedef {{finished:RecapRow[], decisions:RecapRow[], risks:RecapRow[], evidence:RecapRow[], limited:boolean}} Recap */
/** @typedef {{muted?:boolean, quiet?:Pick<ReadonlyMap<string, unknown>, 'has'>, seen?:ReadonlySet<string>}} RecapOptions */
/** @typedef {(group: Exclude<keyof Recap, 'limited'>, data: Omit<RecapRow, 'key'>, source?: string) => void} Add */

/** @param {unknown} at @returns {at is number} */
const dated = (at) => typeof at === 'number' && Number.isSafeInteger(at) && at > 0 && at <= 8.64e15
/** @param {unknown} value @returns {value is string} */
const revision = (value) => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
/** @param {string} text */
const excerpt = (text) => {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > 140 ? value.slice(0, 139).trimEnd() + '…' : value
}
/** @param {RecapRow} a @param {RecapRow} b */
const byDate = (a, b) => (b.at ?? 0) - (a.at ?? 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)

/** @param {Attempt} run */
function endTime(run) {
  if (!dated(run.endedAt)) return
  if (run.startedAt != null && (!dated(run.startedAt) || run.startedAt > run.endedAt)) return
  return run.endedAt
}

// A status alone cannot date a transition. Index only retained events with
// the right record type. A task and a note may have the same id.
/** @param {Project['events']} events @param {number} since */
function history(events, since) {
  const completed = new Map()
  const resolved = new Map()
  const edited = new Map()
  let oldest = Infinity
  for (const e of events) {
    if (!dated(e.at)) continue
    oldest = Math.min(oldest, e.at)
    if (!e.ref) continue
    if (e.kind === 'task' && /^Completed\b/.test(e.text))
      completed.set(e.ref, Math.max(completed.get(e.ref) || 0, e.at))
    if (e.kind === 'decision') resolved.set(e.ref, Math.max(resolved.get(e.ref) || 0, e.at))
    if (e.kind === 'note' && e.text === 'Updated note')
      edited.set(e.ref, Math.max(edited.get(e.ref) || 0, e.at))
  }
  return { completed, resolved, edited, limited: events.length >= 200 && oldest > since }
}

/** @param {Issue} issue @param {Map<string,Task>} tasks */
function issuePanel(issue, tasks) {
  if (issue.kind === 'budget') return { kind: 'usage', id: issue.id }
  if (issue.kind === 'decision change' || issue.kind === 'check')
    return issue.task && tasks.has(issue.task) ? { kind: 'task', id: issue.task } : undefined
  return { kind: 'issue', id: issue.id }
}

const checkLabels = new Map([
  ['passed', 'Check passed'],
  ['failed', 'Check failed'],
  ['timedOut', 'Check timed out'],
  ['stale', 'Check became stale'],
  ['cancelled', 'Check cancelled'],
  ['interrupted', 'Check interrupted'],
])

/** @param {import('../checks/types').CheckRun['stdout']} stream */
const receipt = (stream) =>
  stream && Number.isSafeInteger(stream.bytes) && stream.bytes >= 0 && /^[a-f0-9]{64}$/.test(stream.digest)

// These are historical observations in the task's run history. A previous
// check says nothing about the current checkout, or who authored a change.
/** @param {Task} task @param {Attempt | undefined} attempt @param {Map<string,Task>} tasks @param {Add} add */
function evidence(task, attempt, tasks, add) {
  const panel = { kind: 'task', id: task.id }
  const title = task.title
  const check = Array.isArray(task.checkRuns) ? task.checkRuns.at(-1) : undefined
  const label = check && checkLabels.get(check.status)
  if (
    label &&
    check.id &&
    check.name &&
    check.worker &&
    check.source &&
    dated(check.startedAt) &&
    dated(check.endedAt) &&
    check.startedAt <= check.endedAt &&
    revision(check.revision) &&
    (check.status !== 'passed' ||
      (check.code === 0 && !check.signal && receipt(check.stdout) && receipt(check.stderr)))
  ) {
    add('evidence', {
      panel: { ...panel, tab: 'checks', source: check.id },
      label,
      title,
      worker: check.worker,
      at: check.endedAt,
      detail: check.name + ' · ' + check.revision.slice(0, 8),
    })
  }

  if (!attempt?.turn || !dated(attempt.startedAt)) return
  const { worker, before, after } = attempt
  const verified =
    Array.isArray(attempt.verified) &&
    attempt.verified.filter((v) => tasks.has(v.task) && revision(v.revision))
  if (verified && verified.length)
    add(
      'evidence',
      {
        panel,
        label: 'Prerequisites verified',
        title,
        worker,
        at: attempt.startedAt,
        detail: verified.map((v) => v.revision.slice(0, 8)).join(', '),
      },
      'verified',
    )
  if (
    attempt.status !== 'completed' ||
    before?.error ||
    after?.error ||
    before?.dirty !== false ||
    after?.dirty !== false ||
    before.branch !== after.branch ||
    !revision(before.revision) ||
    !revision(after.revision) ||
    before.revision === after.revision
  )
    return
  const shared = attempt.concurrent || attempt.shared
  add(
    'evidence',
    {
      panel,
      label: shared ? 'Shared checkout changed' : 'Checkout changed',
      title,
      worker,
      at: endTime(attempt),
      detail: before.revision.slice(0, 8) + ' → ' + after.revision.slice(0, 8),
    },
    'checkout',
  )
}

/**
 * Summarize one project snapshot. Pass an exclusive epoch-ms cutoff, or 0
 * for all dated records. With a set of seen keys, unseen records exactly
 * at the cutoff are also included. Invalid cutoffs show only current risks.
 * Risks can predate the visit. Their onset is omitted when not recorded.
 * `limited` means the 200-event window may have lost relevant transitions.
 * Pass useAttention().quiet or mute the entire project's routine updates.
 * @param {Project} project
 * @param {number} sinceTimestamp
 * @param {RecapOptions} [options]
 * @returns {Recap}
 */
export function recap(project, sinceTimestamp, { muted = false, quiet, seen } = {}) {
  const since = sinceTimestamp === 0 || dated(sinceTimestamp) ? sinceTimestamp : Infinity
  // With an inclusive boundary the retained log could omit other events from
  // the oldest millisecond, even when it reaches the marker exactly.
  const { completed, resolved, edited, limited } = history(project.events, seen ? since - 1 : since)
  /** @type {Recap} */
  const result = { finished: [], decisions: [], risks: [], evidence: [], limited }
  const tasks = new Map(project.tasks.map((task) => [task.id, task]))
  const accepted = new Map()
  const answered = new Set()
  const claimedTasks = new Set()
  const claimedMessages = new Set()

  /** @type {Add} */
  const add = (group, { panel, label, title, worker, at, detail }, source = '') => {
    if (!panel?.id || !title) return
    if (group !== 'risks' && (!dated(at) || at < since)) return
    if (
      (group === 'finished' || group === 'evidence') &&
      (muted || (worker && quiet?.has(threadKey(project, worker))))
    )
      return
    const key = JSON.stringify([project.id, group, panel, source])
    if (group !== 'risks' && at === since && (!seen || seen.has(key))) return
    /** @type {RecapRow} */
    const row = { key, panel, label, title: excerpt(title) }
    if (worker) row.worker = worker
    if (dated(at)) row.at = at
    if (detail) row.detail = excerpt(detail)
    result[group].push(row)
  }

  // One shared answer has several issued receipts. Keep the current brief
  // entry, including any later correction, instead of repeating each receipt.
  for (const note of project.notes) {
    const panel = { kind: 'brief', id: note.id }
    if (!note.decision) {
      const changed = note.updatedAt ?? edited.get(note.id)
      add('evidence', {
        panel,
        label: changed ? 'Updated note' : 'Saved note',
        title: note.text,
        worker: note.worker,
        at: changed ?? note.at,
      })
      continue
    }
    let at = note.updatedAt ?? note.at
    const sources = new Set(note.sources?.map((s) => s.issue))
    if (note.issue) sources.add(note.issue)
    for (const issue of sources) {
      answered.add(issue)
      if (resolved.has(issue)) at = Math.max(at, resolved.get(issue))
    }
    const label = note.withdrawn
      ? 'Decision withdrawn'
      : note.updatedAt
        ? 'Decision revised'
        : sources.size > 1
          ? 'Shared decision'
          : 'Decision recorded'
    add(
      'decisions',
      {
        panel,
        label,
        title: note.text,
        worker: sources.size > 1 ? undefined : note.worker,
        at,
      },
      String(note.revision ?? 1),
    )
  }

  for (const issue of project.issues) {
    const panel = issuePanel(issue, tasks)
    if (!panel) continue
    const { title, worker } = issue
    if (!issue.closed) {
      claimedTasks.add(issue.task)
      claimedMessages.add(issue.message)
      for (const id of issue.deliveries ?? []) claimedMessages.add(id)
      // Derived holds can carry the assignment's creation date. They are
      // actionable now, but their start time is unknown.
      const derived = ['budget', 'check', 'decision change', 'effort'].includes(issue.kind)
      const label = isPermission(issue) ? 'Permission needed' : 'Needs attention'
      add('risks', { panel, label, title, worker, at: derived ? undefined : issue.at }, issue.id)
      continue
    }
    const at = resolved.get(issue.id)
    if (
      issue.kind === 'review' &&
      issue.closed === 'Accept result' &&
      issue.task &&
      tasks.get(issue.task)?.status === 'completed'
    ) {
      // The final turn ended before review. Even an undated acceptance must
      // prevent that earlier timestamp from being used as the completion.
      accepted.set(issue.task, at)
    } else if (!answered.has(issue.id)) {
      // Only show the fixed approval choices. Free-form answers and command
      // details stay behind the request link.
      const detail =
        isPermission(issue) && ['Allow once', 'Decline'].includes(issue.closed) ? issue.closed : undefined
      add('decisions', { panel, label: 'Request closed', title, worker, at, detail })
    }
  }

  for (const task of project.tasks) {
    const { id, status, title, worker } = task
    const panel = { kind: 'task', id }
    const last = Array.isArray(task.attempts) ? task.attempts.at(-1) : undefined
    const ended =
      last?.status === status && (!last.worker || last.worker === worker) ? endTime(last) : undefined
    if (status === 'completed') {
      const at = accepted.has(id)
        ? accepted.get(id)
        : (completed.get(id) ?? (task.review ? undefined : ended))
      add('finished', { panel, label: accepted.has(id) ? 'Result accepted' : 'Completed', title, worker, at })
    } else if (status !== 'cancelled' && !claimedTasks.has(id)) {
      if (status === 'failed' || status === 'interrupted')
        add('risks', {
          panel,
          label: status === 'failed' ? 'Failed' : 'Interrupted',
          title,
          worker,
          at: ended,
        })
      else if (status === 'blocked' || task.waitReason)
        add('risks', { panel, label: task.waitReason ? 'Checkout blocked' : 'Blocked', title, worker })
      else if (
        status === 'waiting' &&
        task.deps?.some((key) => {
          const dep = tasks.get(key)
          return !dep || (dep.status === 'cancelled' && dep.parent !== id)
        })
      )
        add('risks', { panel, label: 'Prerequisite unavailable', title, worker })
    }
    if (!project.demo && !muted) evidence(task, last, tasks, add)
  }

  for (const message of project.messages) {
    if (message.dismissed || message.state === 'acted' || claimedMessages.has(message.id)) continue
    const last = Array.isArray(message.attempts) ? message.attempts.at(-1) : undefined
    const stopped =
      last?.id &&
      last.id === message.attempt &&
      last.worker === message.to &&
      (last.status === 'failed' || last.status === 'interrupted')
    if (message.failed || stopped)
      add('risks', {
        panel: { kind: 'message', id: message.id },
        label: 'Delivery needs review',
        title: message.text,
        worker: message.to,
        at: stopped ? endTime(last) : undefined,
      })
  }

  for (const group of [result.finished, result.decisions, result.evidence]) group.sort(byDate)
  result.risks.sort(
    (a, b) =>
      Number(b.label === 'Permission needed') - Number(a.label === 'Permission needed') || byDate(a, b),
  )
  return result
}
