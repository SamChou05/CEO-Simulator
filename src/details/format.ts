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

// The coordinator appends the expected outcome to any decision warning.
// Older reviews only retain the combined text.
export function reviewReason(reason?: string, expected?: string) {
  return expected && (reason === expected || reason?.endsWith(' ' + expected))
    ? reason.slice(0, -expected.length).trimEnd()
    : reason
}
