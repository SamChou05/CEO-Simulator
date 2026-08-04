import { useEffect, useId, useMemo, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { resolveCalendar } from '../../server/missions/calendar.mjs'
import type { MissionSchedule } from '../../server/missions/schedules.mjs'
import type { Project } from '../types'
import type { Go } from '../Work'
import { matchQuery } from '../work/projection'
import { resolveScheduleSource } from './scheduleSource'
import { useMissionText } from './useMissionText'
import './scheduledInbox.css'

export type ScheduledReview = { project: Project; schedule: MissionSchedule }

export function ReviewCount({ count }: { count: number }) {
  if (!count) return null
  const label = count + (count === 1 ? ' scheduled review due' : ' scheduled reviews due')
  return (
    <span className="scheduled-count" role="img" aria-label={label} title={label}>
      <CalendarClock size={14} aria-hidden /> {count}
    </span>
  )
}

export function useScheduledReviews(projects: Project[]): ScheduledReview[] {
  // Main already ticks every 20 seconds. Also catch up immediately after sleep.
  const [, tick] = useState(0)
  useEffect(() => {
    const refresh = () => {
      if (!document.hidden) tick((n) => n + 1)
    }
    window.addEventListener('focus', refresh)
    window.addEventListener('pageshow', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener('pageshow', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const now = Date.now()
  const due: ScheduledReview[] = []
  for (const project of projects) {
    if (project.demo) continue
    for (const schedule of project.missionSchedules ?? []) {
      if (schedule.state === 'active' && schedule.next && schedule.next.instant <= now)
        due.push({ project, schedule })
    }
  }
  return due
}

const problems = {
  missing: 'Workflow missing in this browser',
  changed: 'Saved workflow has changed',
  duplicate: 'Multiple workflows share this ID',
  invalid: 'Invalid saved workflow',
  unavailable: 'Cannot verify workflow in this browser',
}

function durable(key: string, text: string) {
  try {
    return (localStorage.getItem(key) ?? '') === text
  } catch {
    return false
  }
}

function useWorkflowLabel(project: string, raw: string | null, { templateId, fingerprint }: MissionSchedule) {
  // Snapshot objects are recreated on every update. Invalidate a label only
  // when the actual source changes, and hide the old name while hashing.
  const source = useMemo(
    () => ({ project, raw, templateId, fingerprint }),
    [project, raw, templateId, fingerprint],
  )
  const [label, setLabel] = useState<{ source: typeof source; text: string; repair: boolean }>()
  useEffect(() => {
    if (source.raw === null) return
    let stale = false
    const { project, raw, templateId, fingerprint } = source
    resolveScheduleSource(project, raw, templateId, fingerprint ?? '').then((result) => {
      if (stale) return
      if (!durable('relay:missions:templates:' + project, raw))
        setLabel({ source, text: problems.unavailable, repair: true })
      else if (result.status === 'ready') setLabel({ source, text: result.template.name, repair: false })
      else setLabel({ source, text: problems[result.status], repair: true })
    })
    return () => {
      stale = true
    }
  }, [source])
  if (raw === null) return { text: problems.unavailable, repair: true }
  return label?.source === source ? label : undefined
}

function useDates({ rule: { frequency, start, time, timeZone }, next, through }: MissionSchedule) {
  const first = next!.date
  const minute = Math.floor(Date.now() / 60000)
  return useMemo(() => {
    try {
      const { due } = resolveCalendar({ frequency, start, time, timeZone }, minute * 60000, through)
      if (due && due.date >= first) {
        // Format civil dates as written, even if the viewer has travelled.
        const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
        const date = (day: string) => fmt.format(new Date(day + 'T00:00:00Z'))
        return due.date === first ? date(first) : date(first) + ' through ' + date(due.date)
      }
    } catch {
      // The browser may not know the host's zone.
    }
    return first + ' · Confirm dates in review'
  }, [frequency, start, time, timeZone, minute, through, first])
}

type RowProps = ScheduledReview & { raw: string | null; go: Go; query: string }

function ReviewRow({ project, schedule, raw, go, query }: RowProps) {
  const id = useId()
  const label = useWorkflowLabel(project.id, raw, schedule)
  const dates = useDates(schedule)
  const { frequency, time, timeZone } = schedule.rule
  const cadence = { once: 'Once', daily: 'Daily', weekly: 'Weekly' }[frequency]
  if (!matchQuery(query)(project.name, project.cwd, label?.text, dates, cadence, time, timeZone))
    return label ? null : <div className="scheduled-note">Checking saved workflow…</div>

  const review = () =>
    go({ kind: 'missions', tab: 'scheduled', id: schedule.id, scheduleRevision: schedule.revision }, project)
  const manage = () => go({ kind: 'missions', tab: 'schedules', id: schedule.id }, project)
  return (
    <article aria-labelledby={id}>
      <div id={id}>
        <div>
          {project.name}
          {project.cwd && ' · ' + project.cwd}
        </div>
        <strong>{label?.text ?? 'Checking saved workflow…'}</strong>
        <div>Due {dates}</div>
        <div>
          {cadence} at {time} · {timeZone}
          {schedule.next?.repeated && ' · Earlier occurrence'}
        </div>
      </div>
      <div className="scheduled-actions">
        <button type="button" className="btn" aria-describedby={id} onClick={review}>
          Review
        </button>
        <button type="button" className="btn" aria-describedby={id} onClick={manage}>
          {label?.repair ? 'Repair' : 'Manage'}
        </button>
      </div>
    </article>
  )
}

function ProjectReviews({
  project,
  schedules,
  go,
  query,
}: {
  project: Project
  schedules: MissionSchedule[]
  go: Go
  query: string
}) {
  const key = 'relay:missions:templates:' + project.id
  const { text, temporary } = useMissionText(key)
  const raw = !temporary && durable(key, text) ? text : null
  return schedules.map((schedule) => (
    <ReviewRow key={schedule.id} project={project} schedule={schedule} raw={raw} go={go} query={query} />
  ))
}

export function ScheduledInbox({
  projects,
  due,
  go,
  query = '',
}: {
  projects: Project[]
  due: ScheduledReview[]
  go: Go
  query?: string
}) {
  const heading = useId()
  const groups = new Map(projects.map((project) => [project.id, [] as MissionSchedule[]]))
  let count = 0
  for (const { project, schedule } of due) {
    const group = groups.get(project.id)
    if (group) {
      group.push(schedule)
      count++
    }
  }
  if (!count) return null

  return (
    <section className="scheduled-inbox" aria-labelledby={heading}>
      <h2 id={heading}>
        <CalendarClock size={17} aria-hidden="true" /> Scheduled reviews
        {!query.trim() && <span>{count} due</span>}
      </h2>
      <p>Opening a review won’t start a mission.</p>
      <div className="records">
        {query.trim() && (
          <div className="scheduled-empty" role="status">
            No scheduled reviews match this search.
          </div>
        )}
        {projects.map((project) => {
          const schedules = groups.get(project.id)!
          return schedules.length ? (
            <ProjectReviews key={project.id} project={project} schedules={schedules} go={go} query={query} />
          ) : null
        })}
      </div>
    </section>
  )
}
