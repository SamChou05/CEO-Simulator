// A warm thread may keep the previous settings without a new notification.
// Only act on a report that contradicts this run's read-only policy.
function contradiction(run, { method, params }) {
  const turn = params?.turnId || params?.turn?.id
  if (turn && turn !== run.turn) return
  if (method === 'thread/settings/updated') {
    const { approvalPolicy, sandboxPolicy } = params.threadSettings ?? {}
    if (approvalPolicy !== undefined && approvalPolicy !== 'never')
      return 'an approval policy other than “never”'
    if (sandboxPolicy?.networkAccess === true) return 'network access enabled'
    if (sandboxPolicy !== undefined && sandboxPolicy?.type !== 'readOnly')
      return 'a change to the read-only sandbox'
  }
  if (
    method === 'item/completed' &&
    turn &&
    params.item?.type === 'fileChange' &&
    params.item.status === 'completed'
  )
    return 'a completed file change'
}

// A settings report can precede the turn/start reply and has no turn ID.
// Persist it immediately. Check buffered turn-specific reports against the
// acknowledged ID before replaying any queued completion.
export function guardPlanning(c, p, w, packets) {
  const run = w.run
  if (!run.planningFailure) {
    for (const packet of packets) {
      if (packet.id != null) continue
      const cause = contradiction(run, packet)
      if (!cause) continue
      run.planningFailure =
        'Codex reported ' +
        cause +
        ' during planning. Relay withheld the proposal. Review the thread and checkout before retrying.'
      c.log(p, w.id, 'warning', run.planningFailure, run.task)
      break
    }
  }
  // Keep ownership until the turn really ends, even if the stop is rejected.
  // Use the normal timeout and stop review path for an unconfirmed interrupt.
  if (!run.planningFailure || !run.turn || run.finishing || run.stop) return
  if (packets.some(({ method, params }) => method === 'turn/completed' && params.turn?.id === run.turn))
    return
  run.planningStop = true
  c.stop(p, w, 'interrupt').catch(() => {
    if (w.run !== run || run.finishing) return
    const review = run.stopIssue && p.issues.find((i) => i.id === run.stopIssue && !i.closed)
    if (review) {
      // Stop retries refresh the instructions but preserve the title.
      review.title = 'Planning conflict · ' + review.title
      review.reason = run.planningFailure + ' ' + review.reason
      c.save(p)
    } else if (!run.stop) {
      delete run.planningStop
      c.log(
        p,
        w.id,
        'warning',
        'Codex did not confirm the planning interruption. Check the active thread.',
        run.task,
      )
    }
  })
}
