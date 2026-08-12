import { saveDraft } from '../runtime-writes.mjs'
import { randomUUID } from 'node:crypto'
import { check } from '../validation.mjs'
import { resolveCalendar } from './calendar.mjs'
import { launchScheduledMission } from './index.mjs'
import {
  actionFields,
  currentSchedule,
  hash,
  readScheduleReview,
  settleSchedule,
  uuid,
} from './schedule-review.mjs'

const edits = new Set([
  'createMissionSchedule',
  'editMissionSchedule',
  'pauseMissionSchedule',
  'resumeMissionSchedule',
  'removeMissionSchedule',
  'skipMissionSchedule',
  'launchScheduledMission',
])
export const isScheduleAction = (type) => edits.has(type)

function source(rows, { templateId, fingerprint }, current) {
  check(
    uuid(templateId) && typeof fingerprint === 'string' && /^[a-f0-9]{64}$/.test(fingerprint),
    'Choose a saved workflow and verify its current version.',
  )
  check(
    !rows.some((s) => s !== current && s.templateId === templateId),
    'This workflow already has a scheduled review. Edit that schedule instead.',
  )
  return { templateId, fingerprint }
}

function start(rule, now) {
  const { due, next } = resolveCalendar(rule, now)
  check(!due && next, 'Choose a future first review.')
  // Validate that a recurrence has a representable successor.
  if (rule.frequency !== 'once') resolveCalendar(rule, next.instant)
  return { rule: { ...rule }, state: 'active', next }
}

function pendingDate(row, now) {
  if (row.state !== 'active' || row.next.instant > now) return null
  // Only one possible date. An updated time-zone database may have removed
  // that wall minute. Keep explicit removal and repair possible, never launch.
  if (row.rule.frequency === 'once') return row.next.date
  const { due } = resolveCalendar(row.rule, now, row.through)
  check(due && due.date >= row.next.date, 'Review the pending dates before discarding them.')
  return due.date
}

function update(p, a, coordinator, now) {
  const rows = p.missionSchedules ?? []
  if (a.type === 'createMissionSchedule') {
    actionFields(p, a, ['templateId', 'fingerprint', 'rule'])
    check(rows.length < 100, 'Remove a scheduled review before adding another. Each project allows 100.')
    const row = { id: randomUUID(), revision: 1, ...source(rows, a), ...start(a.rule, now) }
    return { result: row.id, missionSchedules: [...rows, row] }
  }
  if (a.type === 'skipMissionSchedule') {
    actionFields(p, a, ['schedule'])
    const review = readScheduleReview(a.schedule)
    return { result: review.id, missionSchedules: settleSchedule(p, review, coordinator) }
  }

  const row = currentSchedule(p, a.id, a.expectedRevision)
  const editing = a.type === 'editMissionSchedule'
  const replacing = editing && Object.hasOwn(a, 'rule')
  const discarding = replacing || a.type === 'pauseMissionSchedule' || a.type === 'removeMissionSchedule'
  actionFields(p, a, [
    'id',
    'expectedRevision',
    ...(editing ? ['templateId', 'fingerprint', 'rule'] : []),
    ...(discarding ? ['expectedThrough'] : []),
  ])
  // The calendar can advance while a discard confirmation is on screen even
  // when no one edited the row. Compare both revision and displayed date.
  const through = discarding ? pendingDate(row, now) : null
  if (discarding)
    check(
      a.expectedThrough === through,
      'The pending review dates changed. Review the latest dates before discarding them.',
    )

  const replace = (next) => ({
    result: row.id,
    missionSchedules: rows.map((s) => (s === row ? { ...next, revision: row.revision + 1 } : s)),
  })
  switch (a.type) {
    case 'removeMissionSchedule':
      return { result: row.id, missionSchedules: rows.filter((s) => s !== row) }
    case 'pauseMissionSchedule':
      check(row.state === 'active', 'Only active schedules can be paused.')
      return replace({ ...row, state: 'paused', next: null, ...(through && { through }) })
    case 'resumeMissionSchedule': {
      check(row.state === 'paused', 'Only paused schedules can be resumed.')
      const { due, next } = resolveCalendar(row.rule, now, row.through)
      check(next, 'Choose a new future time for this one-time review.')
      return replace({ ...row, state: 'active', next, ...(due && { through: due.date }) })
    }
    case 'editMissionSchedule': {
      const relink = Object.hasOwn(a, 'templateId') || Object.hasOwn(a, 'fingerprint')
      check(relink || replacing, 'Choose a new time or link a saved workflow.')
      const ref = source(rows, relink ? a : row, row)
      if (!replacing) return replace({ ...row, ...ref })
      return replace({ id: row.id, ...ref, ...start(a.rule, now) })
    }
    default:
      throw new Error('Unknown scheduled review action.')
  }
}

// No await between revision checks and the SQLite commit. Store holds the
// workspace lock. Record the request in that same transaction, never in the
// generic post-dispatch save, which cannot distinguish changed input.
export function scheduleAction(p, a, coordinator, op) {
  check(!p.demo && p.id === a.project, 'Choose a real project for a scheduled review.')
  const request = hash(a)
  const previous = p.calls[op]
  if (previous) {
    check(previous.scheduleRequest === request, 'This request key was already used for a different action.')
    return previous.result
  }
  const calls = (result) => ({ ...p.calls, [op]: { result, scheduleRequest: request } })
  if (a.type === 'launchScheduledMission')
    return launchScheduledMission(p, a, coordinator, calls(a.missionId))

  const { result, missionSchedules } = update(p, a, coordinator, Date.now())
  const changes = { missionSchedules, calls: calls(result) }
  // Metadata-only writes must not schedule tasks, wake the queue, create
  // worker issues or broadcast template information through history.
  saveDraft(coordinator, p, { ...p, ...changes })
  Object.assign(p, changes)
  coordinator.changed()
  return result
}
