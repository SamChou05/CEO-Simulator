// Locks arbitrate simultaneous delivery. An open tab can also miss the winning
// tab's lifetime entirely, e.g. while a background browser suspends its feed.
// Share bounded, in-memory receipts only with other open tabs, never issue content.
type Receipt = { tag: string; at: number; state: 'shown' | 'removed' | 'resolved' }

export const moment = () => performance.timeOrigin + performance.now()

export function noticeChannel(onClose: (tag: string, through?: number) => void) {
  const recent = new Map<string, Receipt>()
  let channel: BroadcastChannel | undefined

  function record(receipt: Receipt) {
    const { tag, at } = receipt
    const previous = recent.get(tag)
    // A persisted answer is final. A derived hold can disappear and reopen.
    if (previous?.state === 'resolved' || (receipt.state !== 'resolved' && previous && previous.at > at))
      return false
    recent.delete(tag)
    if (recent.size >= 128) recent.delete(recent.keys().next().value!)
    recent.set(tag, receipt)
    return true
  }

  try {
    channel = new BroadcastChannel('relay:alerts')
    channel.onmessage = ({ data }) => {
      if (
        typeof data?.tag !== 'string' ||
        !Number.isFinite(data.at) ||
        !['shown', 'removed', 'resolved'].includes(data.state)
      )
        return
      if (!record(data)) return
      if (data.state === 'resolved') onClose(data.tag)
      if (data.state === 'removed') onClose(data.tag, data.at)
    }
  } catch {
    // Browser policy may disable this channel. Locks and native tags still work.
  }

  return {
    skip(tag: string, opened: number) {
      const last = recent.get(tag)
      if (!last) return false
      if (last.state === 'resolved') return true
      // Compare when the claim started. A suspended tab may resume much later.
      return last.state === 'removed' ? opened <= last.at : opened - last.at < 60_000
    },
    publish(tag: string, state: Receipt['state'], at = moment()) {
      const receipt = { tag, state, at }
      if (!record(receipt)) return
      try {
        channel?.postMessage(receipt)
      } catch {
        // Losing access to this channel must not interrupt the in-app Inbox.
      }
    },
    stop() {
      channel?.close()
      channel = undefined
      recent.clear()
    },
  }
}
