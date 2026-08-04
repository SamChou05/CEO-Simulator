import type { CalendarRule, Slot } from './calendar.mjs'

export type MissionSchedule = {
  id: string
  revision: number
  templateId: string
  fingerprint: string
  rule: CalendarRule
  state: 'active' | 'paused' | 'completed'
  /** Earliest outstanding slot, unaffected by time spent offline. */
  next: Slot | null
  /** Last covered calendar date under this rule. */
  through?: string
}

export type ScheduleOrigin = {
  id: string
  revision: number
  first: string
  through: string
}

export type ScheduleReview = ScheduleOrigin & {
  templateId: string
  fingerprint: string
  approval: string
}
