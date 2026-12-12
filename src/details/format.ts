export const date = (timestamp: number) =>
  new Date(timestamp).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  })

export const time = (timestamp?: number) =>
  timestamp ? new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : ''

export const kinds: Record<string, string> = { message: 'Message', question: 'Question', handoff: 'Handoff' }
