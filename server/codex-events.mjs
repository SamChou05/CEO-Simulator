import { actionStarted, actionFinished } from './action-observations.mjs'
import { commandCompleted } from './attempt-commands.mjs'
import { observeRecoveryEvent } from './recovery/reconcile-items.mjs'
import { observeItem } from './live-items.mjs'
import { updatePatch } from './codex-approvals.mjs'
import { traceApproval, traceCodingItem } from './coding-trace.mjs'
import { addReply } from './conversation.mjs'
import { editingPeer, pathList } from './delegation-scope.mjs'
import { guardPlanning } from './missions/planning-guard.mjs'
import { openIssue, task } from './scheduling.mjs'
import { uniqueWorker } from './worker-location.mjs'
import { checkout, short } from './turn-context.mjs'
import { usageEvent } from './usage/index.mjs'
import { clearOutput, finalText, matchesTurn, visibleItem } from './turn-output.mjs'

export function handleCodexEvent(c, packet) {
  const { method, params: q } = packet
  if (!q || typeof q !== 'object') return
  const { p, w } = c.find(q?.threadId)
  if (method === 'thread/tokenUsage/updated') {
    if (usageEvent(p, w, { method, params: q })) c.observe(p)
    return
  }
  if (w?.run?.turn && observeRecoveryEvent(w.run, method, q)) c.observe(p)
  // The CLI can keep its source cache after removing the corresponding
  // history. Republish even unchanged groups on this worker's next turn.
  if (w && method === 'item/completed' && q.item?.type === 'contextCompaction') {
    c.contextVersions.set(w, (c.contextVersions.get(w) ?? 0) + 1)
    return
  }
  if (method === 'thread/closed') {
    c.loaded.delete(q.threadId)
    if (w?.run) c.fail(p, w, 'The Codex thread closed unexpectedly.', 'interrupted')
    return
  }
  if (
    w?.run?.planning &&
    !w.run.planningFailure &&
    (w.run.turn || c.accepting.has(w.run)) &&
    (method === 'thread/settings/updated' || method === 'item/completed')
  )
    guardPlanning(c, p, w, [packet])
  if (!w?.run?.turn) return
  const r = w.run
  if ((q.turnId && r.turn !== q.turnId) || (q.turn?.id && r.turn !== q.turn.id)) return
  // Checkout preparation can settle while finish() awaits its own checkout
  // observation. The pool has already retired this individual request ID.
  if (method === 'serverRequest/resolved') {
    for (const ticket of c.pendingTools.values())
      if (ticket.run === r && ticket.requests.delete(q.requestId)) return
  }
  if (r.finishing) return
  if (method === 'item/fileChange/patchUpdated') {
    if (q.turnId === r.turn) updatePatch(c, p, w, q.itemId, q.changes)
    return
  }
  if (method === 'serverRequest/resolved') {
    const live = c.requests.get(q.requestId)
    if (!live || live.w !== w || live.run !== r || live.turn !== r.turn) return
    c.requests.delete(q.requestId)
    const i = live.issue
    const replacement = [...c.requests].find(([, value]) => value === live)
    if (replacement) {
      if (i.request === q.requestId) {
        i.request = replacement[0]
        c.observe(p)
      }
      return
    }
    i.closed = 'Resolved by Codex'
    traceApproval(live, 'approval.resolved')
    const t = i.task && task(p, i.task)
    if (t?.status === 'blocked' && !openIssue(p, w.id)) t.status = 'working'
    c.activity(p, w.id, 'decision', 'Codex resolved “' + short(i.title) + '”', i.id)
    c.pump(p)
    return
  }
  if (method === 'turn/started') {
    if (q.turn?.id !== r.turn) return
    c.observe(p)
  }
  if (method === 'item/agentMessage/delta') {
    if (!q.itemId || typeof q.delta !== 'string') return
    clearOutput(r)
    if (r.planning) r.planningMessage = q.itemId
    addReply(w, q.itemId, q.delta, { delta: true, planning: r.planning })
    c.changed()
  }
  if (method === 'item/started' || method === 'item/completed') {
    const it = q.item
    if (!it?.type) return
    const completed = method === 'item/completed'
    if (it.type === 'userMessage') c.questionTurns.observeInput(w, it, q.turnId)
    if (it.type === 'agentMessage') {
      // A newer incomplete item must not promote a prior command or answer.
      clearOutput(r)
      if (q.turnId !== r.turn || !matchesTurn(w, it) || !visibleItem(it)) return
    }
    // Commands and file changes already publish their activity below.
    const observed = observeItem(r, q.turnId, it, completed)
    traceCodingItem(r, q.turnId, it, completed)
    if (completed && q.turnId === r.turn) actionFinished(p, w, it)
    if (observed && !['commandExecution', 'fileChange'].includes(it.type)) c.changed()
    if (it.type === 'agentMessage' && method === 'item/completed') {
      if (typeof it.text !== 'string') return
      const final = finalText(it)
      addReply(w, it.id, it.text, { planning: r.planning, phase: final ? it.phase : 'commentary' })
      if (final) {
        r.output = it.text
        r.outputId = it.id
      }
      if (r.planning) {
        r.finalAnswer = final && it.phase === 'final_answer'
        r.planningMessage = r.finalAnswer ? it.id : undefined
      }
      c.activity(
        p,
        w.id,
        'reply',
        r.finalAnswer ? 'Returned a mission draft for validation' : short(it.text),
        it.id,
      )
    }
    if (it.type === 'commandExecution') {
      if (!completed) actionStarted(c, p, w, it, q.turnId, 'command', 'Running command', it.command)
      else commandCompleted(c, p, w, q)
    }
    if (it.type === 'fileChange') {
      const files = Array.isArray(it.changes)
        ? it.changes.flatMap((x) => [x?.path, x?.kind?.move_path].filter((f) => typeof f === 'string' && f))
        : []
      if (method === 'item/started') updatePatch(c, p, w, it.id, it.changes)
      else c.patches.get(r)?.delete(it.id)
      if (!completed) actionStarted(c, p, w, it, q.turnId, 'file', 'Editing files', files.join('\n'))
      else c.activity(p, w.id, 'file', 'File change ' + it.status, it.id, files.join('\n'))
      if (!r.planning && r.task && method === 'item/started') {
        const t = task(p, r.task)
        const scopes = new Set(pathList(t.files))
        files.forEach((f) => scopes.add(f.replace(checkout(p, w) + '/', '')))
        t.files = [...scopes].join(', ')
        if (!t.warned) warnOverlap(c, p, w, t, [...scopes])
      }
    }
  }
  if (method === 'turn/completed' && q.turn?.id === r.turn) c.finish(p, w, q.turn)
}

function warnOverlap(c, p, w, t, targets) {
  const peer = editingPeer(p, w, t, targets, c.accepting)
  if (!peer) return

  t.warned = true
  const recipient = uniqueWorker(p, peer.worker)
  const warning = recipient
    ? 'Shared edits with ' + recipient.name + ' in ' + peer.files + '. Coordinate before continuing.'
    : 'Possible shared edits in ' + peer.files + '. Check assignment ownership before continuing.'
  c.activity(p, w.id, 'warning', warning, t.id)
  if (
    recipient &&
    !recipient.archived &&
    !c.archiving.has(recipient) &&
    recipient.provider !== 'claude' &&
    uniqueWorker(p, w.id) === w &&
    w.provider !== 'claude'
  )
    c.post(
      p,
      {
        kind: 'message',
        to: recipient.id,
        text: 'Potential overlapping edits by ' + w.name + ' in ' + t.files + '. Check before editing.',
      },
      w.id,
    )
  c.steer(p, w, warning).catch(() =>
    c.activity(p, w.id, 'warning', 'Could not send the file overlap reminder to this turn.', t.id),
  )
}
