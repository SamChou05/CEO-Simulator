// Native IDs are scoped to one connection. A resolution can omit turnId.
export function resolves(request, packet) {
  const { requestId, threadId, turnId } = packet.params ?? {}
  return (
    packet.id == null &&
    packet.method === 'serverRequest/resolved' &&
    request?.id != null &&
    request.id === requestId &&
    request.params?.threadId === threadId &&
    (turnId == null || request.params?.turnId === turnId)
  )
}

// A retired tool call must never create work on replay. Preserve approval
// history and later ID reuse, both before turn/start and during login checks.
export function queuePacket(pending, packet) {
  if (packet.id == null && packet.method === 'serverRequest/resolved') {
    for (let i = pending.length - 1; i >= 0; i--) {
      const request = pending[i]
      if (request.method === 'item/tool/call' && resolves(request, packet)) pending.splice(i, 1)
    }
  }
  pending.push(packet)
}
