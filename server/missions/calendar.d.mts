export type CalendarRule = {
  frequency: 'once' | 'daily' | 'weekly'
  start: string // YYYY-MM-DD, anchors the weekday for weekly reviews
  time: string // HH:mm
  timeZone: string // UTC or a named IANA zone
}

export type Slot = {
  date: string
  instant: number // epoch milliseconds, earlier instant for a repeated wall time
  repeated: boolean
}

export function resolveCalendar(
  rule: CalendarRule,
  nowMs: number,
  cursorDate?: string | null,
): {
  /** Latest due occurrence after the settled cursor, coalescing missed dates. */
  due: Slot | null
  next: Slot | null
  /** Local gaps between the current due occurrence (or cursor) and next. */
  skipped: { date: string; reason: string }[]
}
