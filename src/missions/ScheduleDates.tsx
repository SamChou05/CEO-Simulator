import { CalendarDays, Clock3 } from 'lucide-react'
import { resolveCalendar, type CalendarRule, type Slot } from '../../server/missions/calendar.mjs'
import type { MissionSchedule } from '../../server/missions/schedules.mjs'

const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const zones = [...new Set([zone, 'UTC', ...(Intl.supportedValuesOf?.('timeZone') ?? [])])]
const dayFormat = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})
export const day = (date: string) => dayFormat.format(new Date(date + 'T00:00Z'))

export function initialRule(schedule?: MissionSchedule): CalendarRule {
  const now = Date.now()
  const rule = schedule?.rule
  const timeZone = rule?.timeZone || zone
  // Choose tomorrow in the schedule's zone, independent of browser travel.
  try {
    const date = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now)
    const tomorrow = new Date(Date.parse(date + 'T00:00Z') + 86_400_000).toISOString().slice(0, 10)
    return rule
      ? { ...rule, start: resolveCalendar(rule, now, schedule?.through).next?.date ?? tomorrow }
      : { start: tomorrow, time: '09:00', timeZone, frequency: 'weekly' }
  } catch {
    return rule ?? { start: '', time: '09:00', timeZone, frequency: 'weekly' }
  }
}

export function timing(rule: CalendarRule) {
  const frequency =
    rule.frequency === 'weekly'
      ? 'Weekly on ' +
        new Date(rule.start + 'T00:00Z').toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
      : rule.frequency === 'daily'
        ? 'Daily'
        : 'Once on ' + day(rule.start)
  return frequency + ' · ' + rule.time + ' · ' + rule.timeZone
}

// The oldest outstanding date stays pinned while additional dates accrue.
export function outstanding(s: MissionSchedule, now: number) {
  if (s.state !== 'active' || !s.next || s.next.instant > now) return null
  if (s.rule.frequency === 'once') return s.next.date
  // A host and browser can have different time zone databases. Never
  // interpret an unresolvable pending window as permission to discard it.
  try {
    const latest = resolveCalendar(s.rule, now, s.through).due
    return latest && latest.date >= s.next.date ? latest.date : undefined
  } catch {
    return undefined
  }
}

function offset(slot: Slot, time: string) {
  const minutes = Math.round((Date.parse(slot.date + 'T' + time + ':00Z') - slot.instant) / 60000)
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    'UTC' +
    (minutes < 0 ? '-' : '+') +
    two(Math.floor(Math.abs(minutes) / 60)) +
    ':' +
    two(Math.abs(minutes) % 60)
  )
}

export function upcoming(rule: CalendarRule, now: number, resume?: MissionSchedule) {
  if (!rule.start || !rule.time || !rule.timeZone) return { error: 'Choose a date, time and time zone.' }
  try {
    const first = resolveCalendar(rule, now, resume?.through)
    if (!resume && first.due) return { error: 'Choose a future first review.' }
    if (!first.next) return { error: 'This date has passed. Edit the timing to choose a new date.' }
    if (rule.frequency === 'once') return { slots: [first.next], skipped: [] }
    const second = resolveCalendar(rule, first.next.instant, first.next.date)
    return {
      slots: second.next ? [first.next, second.next] : [first.next],
      skipped: [...first.skipped, ...second.skipped],
    }
  } catch (error) {
    return { error: error instanceof RangeError ? error.message : 'Check the calendar and time zone.' }
  }
}

export function ScheduleDates({
  rule,
  preview,
}: {
  rule: CalendarRule
  preview: ReturnType<typeof upcoming>
}) {
  if (!preview.slots)
    return (
      <p className="ms-danger" role="alert">
        {preview.error}
      </p>
    )
  return (
    <section className="sm-dates" aria-label="Upcoming review dates" aria-live="polite">
      <h4>
        <Clock3 size={15} /> {preview.slots.length > 1 ? 'Next two reviews' : 'Next review'}
      </h4>
      {preview.slots.map((slot) => (
        <div className="sm-slot" key={slot.date}>
          <time dateTime={new Date(slot.instant).toISOString()}>{day(slot.date)}</time>
          <span>
            {rule.time} <span className="ms-muted">{offset(slot, rule.time)}</span>
          </span>
        </div>
      ))}
      {preview.skipped.map(({ date }) => (
        <p key={date} className="sm-caution">
          Skipping {day(date)}. {rule.time} does not exist on that date in {rule.timeZone}.
        </p>
      ))}
      {preview.slots.some((slot) => slot.repeated) && (
        <p className="sm-caution">The clock repeats this time. Only the earlier occurrence counts.</p>
      )}
    </section>
  )
}

type Fields = { rule: CalendarRule; change: (rule: CalendarRule) => void }
export function ScheduleFields({ rule, change }: Fields) {
  return (
    <div className="sm-fields">
      <label className="ms-field">
        Repeat
        <select
          aria-label="Repeat"
          value={rule.frequency}
          onChange={(e) => change({ ...rule, frequency: e.target.value as CalendarRule['frequency'] })}
        >
          <option value="once">Once</option>
          <option value="daily">Daily</option>
          <option value="weekly">Weekly</option>
        </select>
      </label>
      <label className="ms-field">
        First review
        <input
          type="date"
          value={rule.start}
          required
          onChange={(e) => change({ ...rule, start: e.target.value })}
        />
      </label>
      <label className="ms-field">
        Time
        <input
          type="time"
          value={rule.time}
          required
          step={60}
          onChange={(e) => change({ ...rule, time: e.target.value })}
        />
      </label>
      <label className="ms-field sm-zone">
        Time zone
        <select
          aria-label="Time zone"
          value={rule.timeZone}
          onChange={(e) => change({ ...rule, timeZone: e.target.value })}
        >
          {!zones.includes(rule.timeZone) && <option>{rule.timeZone}</option>}
          {zones.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      {rule.frequency !== 'once' && (
        <p className="ms-muted sm-rule-help">
          <CalendarDays size={14} /> {rule.frequency === 'weekly' ? 'The first date sets the weekday. ' : ''}
          Missing local times are skipped. A repeated time counts once, at its first occurrence.
        </p>
      )}
    </div>
  )
}
