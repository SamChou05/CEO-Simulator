// Steering a busy peer does not start a metered turn. Allow a few quick
// exchanges in either direction, then require a human to review the pair.
const limit = 6
const windowMs = 60_000

// post() binds replyTo only after matching the outstanding question and the
// two endpoints. Answers, developer interventions and findings that never
// steer an active turn are outside both the limit and exchange dismissals.
const pending = (m) =>
  m?.from &&
  m.to &&
  m.from !== m.to &&
  !m.createdByUser &&
  !m.replyTo &&
  !m.defer &&
  m.state === 'sent' &&
  !m.dismissed &&
  !m.failed &&
  !m.attempt

const matches = (g, m) => (g.from === m.from && g.to === m.to) || (g.to === m.from && g.from === m.to)
const queued = (p, g) => p.messages.filter((m) => pending(m) && matches(g, m)).reverse()
const recent = (times, now) => times.filter((at) => at > now - windowMs && at <= now)

export function heldByPeerGuard(p, m) {
  return !!(pending(m) && p.peerGuards?.some((g) => g.hold && matches(g, m)))
}

// Called before saving. If cancellation retired the last held question, the
// pair should not have to approve an empty exchange. Unreviewed messages stay
// parked across restarts, even if the recipient becomes idle.
export function prunePeerGuards(p, now = Date.now()) {
  if (!p.peerGuards) return
  p.peerGuards = p.peerGuards.filter((g) => {
    g.times = recent(g.times, now)
    if (g.hold && !p.messages.some((m) => pending(m) && matches(g, m))) delete g.hold
    return g.hold || g.times.length
  })
  if (!p.peerGuards.length) delete p.peerGuards
}

function issue(p, g) {
  const messages = queued(p, g)
  if (!messages.length) return
  const name = (key) => p.workers.find((w) => w.id === key)?.name || key
  const count = messages.length
  return {
    id: g.hold.id,
    at: g.hold.at,
    kind: 'exchange',
    worker: g.to,
    peer: g.from,
    message: messages[0].id,
    deliveries: messages.map((m) => m.id),
    title: 'Review the exchange between ' + name(g.from) + ' and ' + name(g.to),
    reason:
      'These agents attempted six automatic messages to active turns in one minute. ' +
      count +
      (count === 1 ? ' message is held.' : ' messages are held.') +
      ' Direct instructions and answers to open questions can continue. Stopping dismisses the held messages. Active turns continue.',
    recommendation: 'Stop exchange',
  }
}

// Derived alerts must not occupy the worker's ordinary blocking inbox.
export function peerGuardIssues(p) {
  return (p.peerGuards || [])
    .filter((g) => g.hold)
    .map((g) => issue(p, g))
    .filter(Boolean)
}

// Call synchronously immediately before turn/steer. The coordinator saves the
// reservation with the attempt before the RPC, including uncertain attempts.
export function claimPeerSteer(p, m, now = Date.now()) {
  if (!pending(m) || p.demo) return null
  const guards = (p.peerGuards ??= [])
  let guard = guards.find((g) => matches(g, m))
  if (!guard) {
    guard = { from: m.from, to: m.to, times: [] }
    guards.push(guard)
  }
  guard.times = recent(guard.times, now)
  if (!guard.hold && guard.times.length < limit) {
    guard.times.push(now)
    return null
  }
  if (!guard.hold) {
    guard.from = m.from
    guard.to = m.to
    // A rapid retry can involve the same message and clock tick. A stale
    // approval must never unlock a new hold, even after a restart.
    p.peerGuardSequence = (p.peerGuardSequence || 0) + 1
    guard.hold = { id: 'exchange:' + p.id + ':' + p.peerGuardSequence, at: now }
  }
  return issue(p, guard)
}

export function resolvePeerGuard(p, alert, answer, now = Date.now()) {
  const g = p.peerGuards?.find((g) => g.hold && g.hold.id === alert?.id)
  const messages = g && queued(p, g)
  const selected = Array.isArray(alert?.deliveries) ? alert.deliveries : []
  const reviewed = new Set(selected)
  if (
    !messages?.length ||
    alert.kind !== 'exchange' ||
    alert.worker !== g.to ||
    alert.peer !== g.from ||
    reviewed.size !== messages.length ||
    reviewed.size !== selected.length ||
    messages.some((m) => !reviewed.has(m.id))
  )
    throw new Error('This exchange changed. Review the current messages.')
  if (answer !== 'Allow 6 more' && answer !== 'Stop exchange') throw new Error('Choose an exchange action.')

  delete g.hold
  // Grant a fresh bounded window, never an enduring exemption. Stop retains
  // the recent history so another immediate burst cannot restart the loop.
  if (answer === 'Allow 6 more') g.times = []
  prunePeerGuards(p, now)
  if (answer === 'Allow 6 more') return []

  for (const m of messages) {
    m.dismissed = true
    if (m.kind !== 'question' || !m.task) continue
    const sender = p.tasks.find((t) => t.id === m.task && t.worker === m.from)
    if (sender?.status === 'waiting') {
      sender.status = 'interrupted'
      // A future explicit resume will recheck any remaining questions. A
      // dismissal is not evidence that a peer supplied the requested answer.
      delete sender.peer
    }
  }
  return messages
}
