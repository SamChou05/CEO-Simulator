const clock = { hour: 'numeric', minute: '2-digit' } as const
const calendar = { month: 'short', day: 'numeric', ...clock } as const

export const date = (timestamp: number) => new Date(timestamp).toLocaleString([], calendar)
export const time = (timestamp?: number) =>
  timestamp ? new Date(timestamp).toLocaleTimeString([], clock) : ''

// Find can mount thousands of headers together. Scope the shared formatters
// to an open thread so reopening it picks up changed system time zones.
export function chatClock() {
  const full = new Intl.DateTimeFormat([], calendar)
  const short = new Intl.DateTimeFormat([], clock)
  return (at: number) => {
    const instant = new Date(at)
    if (Number.isNaN(instant.getTime())) return { title: date(at), label: time(at) }
    return { title: full.format(instant), label: at ? short.format(instant) : '' }
  }
}

export const kinds: Record<string, string> = { message: 'Message', question: 'Question', handoff: 'Handoff' }

// The coordinator appends the expected outcome to any decision warning.
// Older reviews only retain the combined text.
export function reviewReason(reason?: string, expected?: string) {
  return expected && (reason === expected || reason?.endsWith(' ' + expected))
    ? reason.slice(0, -expected.length).trimEnd()
    : reason
}
