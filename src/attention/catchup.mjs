/** @typedef {import('../overview/waits.mjs').Project & import('../missions/plan').MissionProject} Project */
/** @typedef {import('../types').Panel} Panel */
/** @typedef {import('../types').Log} Log */
/** @typedef {'result'|'risk'|'decision'|'message'|'finding'} ChangeKind */
/** @typedef {{key:string, project:Project, at:number, kind:ChangeKind, title:string, detail?:string, worker?:string, panel:Panel}} Change */

const priority = { risk: 0, decision: 1, result: 2, message: 3, finding: 4 }
const risks = new Set(['failed', 'error', 'interrupted', 'dependency', 'delivery', 'overlap'])

/** @param {Log} event */
export function isBudgetWarning(event) {
  if (event.kind !== 'warning') return false
  if (event.usage) return event.usage.action === 'hold'
  return event.text === 'Budget decision needed in Usage' && !!event.ref
}

/** @param {Project} p @param {import('../overview/waits.mjs').Wait[]} waits @param {Log} e */
function legacyBudgetRoot(p, waits, e) {
  const wait = waits.find((w) => w.worker === e.worker && (w.task || w.message) === e.ref)
  if (wait && (!e.detail || e.detail === wait.reason)) return wait.root

  // A cancelled stage can leave the original hold in place for its siblings.
  if (!e.detail) return
  const mission = p.missions?.find((m) => m.steps.some((step) => step.task === e.ref))
  if (mission) return waits.find((w) => w.root === 'mission:' + mission.id && w.reason === e.detail)?.root
}

/**
 * The scheduler records one warning per budget, with only the first denied
 * task or message as its reference. A sibling may still be held after that
 * source leaves the queue. Keep the live root even if its warning is gone.
 * @param {Project} p
 */
export function budgetHolds(p) {
  const waits = p.usage?.waits?.filter((w) => w.kind !== 'capacity') ?? []
  /** @type {Map<string, Log | undefined>} */
  const holds = new Map()
  for (const wait of waits) holds.set('budget:' + wait.root, undefined)
  if (!p.usage?.waits) {
    for (const i of p.issues) if (i.kind === 'budget' && !i.closed) holds.set(i.id, undefined)
  }
  if (!holds.size) return holds

  for (const e of p.events) {
    if (!isBudgetWarning(e)) continue
    const root = e.usage ? e.usage.root : legacyBudgetRoot(p, waits, e)
    const id = 'budget:' + root
    if (!root || !holds.has(id)) continue
    // Equal timestamps retain the first (newest) log entry.
    if ((holds.get(id)?.at ?? 0) < e.at) holds.set(id, e)
  }
  return holds
}

/** @param {string} text @param {number} limit */
function excerpt(text, limit) {
  const clean = text.replace(/\s+/g, ' ').trim()
  return clean.length <= limit ? clean : clean.slice(0, limit - 1).trimEnd() + '…'
}

/** @param {Project} p @param {number} since */
function changes(p, since) {
  /** @type {Change[]} */
  const rows = []
  const tasks = new Map(p.tasks.map((t) => [t.id, t]))
  const issues = new Map(p.issues.map((i) => [i.id, i]))
  const workers = new Map(p.workers.map((w) => [w.id, w.name]))
  const reported = new Map()
  const relatedMessages = new Set()
  const relatedFailures = new Map()
  const accepted = new Map()

  /**
   * @param {number | undefined} at @param {ChangeKind} kind @param {Panel} panel
   * @param {string | undefined} worker @param {string} title @param {string} [detail]
   */
  function add(at, kind, panel, worker, title, detail) {
    if (!at || at <= since) return
    const key = JSON.stringify([p.id, panel.kind, panel.id, panel.source])
    rows.push({
      key,
      project: p,
      at,
      kind,
      panel,
      worker,
      title: excerpt(title, 96),
      detail: detail ? excerpt(detail, 160) : undefined,
    })
    if (worker && panel.kind !== 'message') reported.set(worker, Math.max(at, reported.get(worker) || 0))
  }

  // The activity window is bounded. Prefer a retained record over guessing a transition
  // time from when the assignment or question was created.
  /** @type {Map<string, Log>} */
  const events = new Map()
  for (const e of p.events) {
    if (e.at <= since) continue
    if (e.ref && ['task', 'decision', 'note', 'reply'].includes(e.kind)) {
      const key = e.kind + ':' + e.ref
      if ((events.get(key)?.at || 0) < e.at) events.set(key, e)
    }
    if (e.kind === 'warning' || e.kind === 'error') {
      if (isBudgetWarning(e)) continue
      if (e.ref && issues.has(e.ref)) continue
      const task = e.ref && tasks.get(e.ref)
      if (task && ['completed', 'cancelled'].includes(task.status)) continue
      const panel =
        e.worker && workers.has(e.worker)
          ? { kind: 'thread', id: e.worker, tab: 'activity', source: e.id }
          : { kind: 'event', id: e.id }
      add(e.at, 'risk', panel, e.worker, e.text, e.detail)
    }
  }

  // Derived budget issues carry the assignment date, which can predate a
  // fresh denial. Prefer the matched warning time when one was retained.
  for (const [id, warning] of budgetHolds(p)) {
    const issue = issues.get(id)
    add(
      warning?.at ?? issue?.at,
      'risk',
      { kind: 'usage', id },
      issue?.worker ?? warning?.worker,
      issue?.title || warning?.text || 'Review turn limit',
      issue?.reason || warning?.detail,
    )
  }

  const decisions = new Map(p.notes.filter((n) => n.issue && n.decision).map((n) => [n.issue, n]))
  // A shared answer is one decision. Its brief entry links to every successfully
  // answered question. Unanswered requests still appear independently below.
  const shared = new Set()
  for (const n of p.notes) {
    if (!n.decision || !n.sources || n.sources.length < 2) continue
    const at = Math.max(
      n.updatedAt ?? n.at,
      events.get('note:' + n.id)?.at || 0,
      ...n.sources.map(({ issue }) => events.get('decision:' + issue)?.at || 0),
    )
    for (const { issue, worker } of n.sources) {
      shared.add(issue)
      reported.set(worker, Math.max(at, reported.get(worker) || 0))
    }
    add(
      at,
      'decision',
      { kind: 'brief', id: n.id },
      undefined,
      n.withdrawn
        ? 'Withdrew shared decision'
        : n.updatedAt
          ? 'Revised shared decision'
          : 'Answered ' + n.sources.length + ' questions together',
      n.text,
    )
  }
  for (const i of p.issues) {
    // Projected holds carry the source date, not the time the hold began.
    if ((i.kind === 'budget' || i.kind === 'effort') && !i.closed) continue
    const panel = { kind: 'issue', id: i.id }
    if (!i.closed) {
      if (i.message) relatedMessages.add(i.message)
      for (const id of i.deliveries ?? []) relatedMessages.add(id)
    }
    if (i.task && ['failed', 'interrupted'].includes(i.kind))
      relatedFailures.set(i.task, Math.max(i.at, relatedFailures.get(i.task) || 0))
    if (!i.closed) {
      add(
        i.at,
        risks.has(i.kind) ? 'risk' : 'decision',
        panel,
        i.worker,
        i.title,
        i.reason || i.recommendation,
      )
      continue
    }
    if (shared.has(i.id)) continue
    const at = events.get('decision:' + i.id)?.at || decisions.get(i.id)?.at
    if (
      i.kind === 'review' &&
      i.closed === 'Accept result' &&
      i.task &&
      tasks.get(i.task)?.status === 'completed'
    ) {
      // Accepting a review completes the assignment without a separate completion event.
      accepted.set(i.task, at)
    } else {
      add(at, 'decision', panel, i.worker, 'Resolved · ' + i.title, i.closed)
    }
  }

  for (const t of p.tasks) {
    const panel = { kind: 'task', id: t.id }
    const event = events.get('task:' + t.id)
    const latest = t.attempts?.at(-1)
    const attempt = latest?.status === t.status ? latest : undefined
    if (t.status === 'completed') {
      const at = accepted.has(t.id)
        ? accepted.get(t.id)
        : event && /^Completed\b/.test(event.text)
          ? event.at
          : attempt?.endedAt
      add(at, 'result', panel, t.worker, t.title, t.result)
    } else if (
      t.status === 'waiting' &&
      t.waitReason &&
      event?.text === 'Waiting for code in this checkout'
    ) {
      add(event.at, 'risk', panel, t.worker, 'Waiting for code · ' + t.title, t.waitReason)
    } else if (['failed', 'interrupted'].includes(t.status)) {
      const at = event && /^(Failed|Interrupted)\b/.test(event.text) ? event.at : attempt?.endedAt
      if (!at || at <= (relatedFailures.get(t.id) || 0)) continue
      add(
        at,
        'risk',
        panel,
        t.worker,
        (t.status === 'failed' ? 'Failed' : 'Interrupted') + ' · ' + t.title,
        attempt?.reason,
      )
    }
  }

  for (const n of p.notes) {
    if (n.decision && n.sources && n.sources.length > 1) continue
    const event = events.get('note:' + n.id)
    if (n.decision && n.issue && issues.has(n.issue) && !n.updatedAt && event?.text !== 'Updated note')
      continue
    const prefix = n.withdrawn ? 'Withdrawn · ' : n.updatedAt ? 'Revised · ' : ''
    add(
      event?.at || n.updatedAt || n.at,
      n.decision ? 'decision' : 'finding',
      { kind: 'brief', id: n.id },
      n.worker,
      prefix + n.text,
    )
  }

  // A peer reply also marks the original question acted on. Link to the reply only.
  const answered = new Set(p.messages.map((m) => m.replyTo))
  for (const m of p.messages) {
    if (m.dismissed || m.actedByUser || relatedMessages.has(m.id) || answered.has(m.id)) continue
    const panel = { kind: 'message', id: m.id }
    if (m.state === 'acted' && m.actedAt) {
      add(
        m.actedAt,
        'message',
        panel,
        m.to,
        (m.kind === 'question' ? 'Answered' : 'Acted on') + ' · ' + m.text,
        m.result,
      )
    } else if (m.failed && m.state !== 'acted') {
      const latest = m.attempts?.at(-1)
      const failed = latest?.status === 'failed' ? latest : undefined
      add(failed?.endedAt || m.at, 'risk', panel, m.to, 'Delivery failed · ' + m.text, failed?.reason)
    } else if (!m.createdByUser && m.from) {
      const label = m.replyTo
        ? 'Reply'
        : m.kind === 'handoff'
          ? 'Handoff'
          : m.kind === 'question'
            ? 'Question'
            : 'Message'
      const from = workers.get(m.from)
      const detail = m.remaining ? m.text + ' · Next — ' + m.remaining : m.text
      add(m.receivedAt || m.at, 'message', panel, m.to, label + (from ? ' from ' + from : ''), detail)
    }
  }

  // Include just the latest agent response when no more specific evidence covers it.
  for (const w of p.workers) {
    for (let i = w.chat.length - 1; i >= 0; i--) {
      const chat = w.chat[i]
      if (chat.role !== 'agent' || !chat.text.trim()) continue
      const reply = events.get('reply:' + chat.id)
      const completed = reply && reply.worker === w.id
      if (w.run && !completed) continue
      const at = completed ? reply.at : chat.at
      if (at <= (reported.get(w.id) || since)) break
      if (p.notes.some((n) => n.worker === w.id && n.source === chat.id)) break
      if (p.messages.some((m) => m.to === w.id && (m.actedAt || 0) >= at && m.result === chat.text)) break
      add(at, 'message', { kind: 'thread', id: w.id, source: chat.id }, w.id, chat.text)
      break
    }
  }
  return rows
}

/**
 * Changes after the previous visit, newest first. Each row opens its evidence in its own project.
 * @param {Project[]} projects @param {number} since Exclusive epoch milliseconds, or 0 on first visit.
 * @returns {Change[]}
 */
export function catchUp(projects, since = 0) {
  return projects
    .flatMap((p) => changes(p, since))
    .sort((a, b) => b.at - a.at || priority[a.kind] - priority[b.kind] || a.key.localeCompare(b.key))
}
