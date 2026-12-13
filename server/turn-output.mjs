// A conversation can contain commentary, tool-directed messages and private
// items. Only a visible, completed answer can drive a result or a command.
export function visibleItem(item) {
  return (
    item &&
    !item.hidden &&
    !item.isHidden &&
    item.visible !== false &&
    item.visibility !== 'hidden' &&
    item.visibility !== 'private' &&
    item.delivery == null &&
    item.error == null
  )
}

export function finalText(item) {
  return (
    visibleItem(item) &&
    typeof item.text === 'string' &&
    (item.phase == null || item.phase === 'final_answer') &&
    (item.status == null || item.status === 'completed')
  )
}

export function matchesTurn(w, item) {
  return (
    typeof item.id === 'string' &&
    !!item.id &&
    (item.threadId === undefined || item.threadId === w.codex) &&
    (item.turnId === undefined || item.turnId === w.run.turn)
  )
}

export function clearOutput(run) {
  delete run.output
  delete run.outputId
  delete run.finalAnswer
}

// Some clients supply additional item metadata only at completion. It can
// disqualify a streamed answer, never supply a missing one.
export function confirmOutput(w, turn) {
  const r = w.run
  if (!r.outputId || !Array.isArray(turn.items)) return
  const last = turn.items.findLast((item) => item?.type === 'agentMessage')
  if (!last) return
  if (last.id === r.outputId && last.text === r.output && matchesTurn(w, last) && finalText(last)) return
  const previous = w.chat.find((row) => row.id === r.outputId && row.role === 'agent')
  if (previous) delete previous.completedReply
  clearOutput(r)
}
