import { createHash } from 'node:crypto'
import { check } from '../validation.mjs'
import { projectDefaults } from '../project-defaults.mjs'
import { turnAuthority } from '../turn-settings.mjs'
import { limitsOf } from '../usage/budget.mjs'
import { delegationScope, missionVersion } from './authority.mjs'
import { resolveCalendar } from './calendar.mjs'

export const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export const uuid = (s) =>
  typeof s === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s)

export function fields(value, allowed) {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((field) => allowed.includes(field)),
    'Unexpected scheduled review data. Refresh this review before continuing.',
  )
}

export function actionFields(p, a, allowed) {
  check(!p.demo && p.id === a.project, 'Choose a real project for a scheduled review.')
  fields(a, ['type', 'project', 'key', ...allowed])
}

export function currentSchedule(p, id, revision) {
  const matches = p.missionSchedules?.filter((s) => s.id === id)
  const row = matches?.[0]
  check(
    matches?.length === 1 &&
      row.revision === revision &&
      Number.isSafeInteger(revision) &&
      revision > 0 &&
      Number.isSafeInteger(revision + 1),
    'This scheduled review changed or was removed. Refresh to see the latest decision.',
  )
  return row
}

// Bind the displayed snapshot to both the read and the eventual launch. Busy
// state, conversation, usage counters and other turn activity can change freely.
function ownerVersion(p, w, catalog) {
  const { concurrent, turns, peer } = limitsOf(p)
  return hash([
    p.id,
    p.cwd,
    p.branch,
    projectDefaults(p),
    !!p.paused,
    p.queueRevision ?? 0,
    p.briefRevision,
    concurrent,
    turns,
    peer,
    w.id,
    w.name,
    w.role,
    w.instructions,
    w.lead,
    w.receiveDelegation,
    ...(w.definitionRevision ? [w.definitionRevision] : []),
    w.goal?.revision,
    w.goal?.text,
    w.cwd,
    w.branch,
    w.queueRevision,
    !!w.queuePaused,
    w.model,
    w.effort,
    turnAuthority(p, w, catalog),
    ...(w.lead ? [delegationScope(p, w, catalog)] : []),
  ])
}

export function presentScheduleVersions(project, catalog) {
  // presentProject already created detached worker rows for real projects.
  if (project.demo) return project
  for (const worker of project.workers) {
    if (worker.archived) continue
    worker.missionVersion = missionVersion(project, worker, catalog)
    if (project.missionSchedules?.length) worker.scheduleVersion = ownerVersion(project, worker, catalog)
  }
  return project
}

function versions(p, owners, coordinator, expected) {
  const catalog = coordinator.modelCatalog()
  return [...owners].sort().map((id) => {
    const workers = p.workers.filter((w) => w.id === id)
    check(workers.length === 1, 'Choose a current agent by ID for every stage.')
    const worker = coordinator.pick({ ...p, workers }, id)
    const version = ownerVersion(p, worker, catalog)
    check(!expected || expected.get(id) === version, 'Agent settings changed. Review the latest settings.')
    return version
  })
}

const changed = 'The scheduled dates or workflow changed. Review the latest dates before continuing.'
function windowFor(p, row, now) {
  check(row.state === 'active' && row.next && row.next.instant <= now, 'This scheduled review is not due.')
  const { due, next } = resolveCalendar(row.rule, now, row.through)
  check(due && due.date >= row.next.date, changed)
  // A host time-zone database update can move even a previously saved slot.
  const first = resolveCalendar(row.rule, row.next.instant - 1, row.through).next
  check(
    first?.date === row.next.date && first.instant === row.next.instant,
    'Time-zone rules changed. Edit the schedule to choose a new first date.',
  )
  const { id, revision, templateId, fingerprint } = row
  const review = { id, revision, first: first.date, through: due.date, templateId, fingerprint }
  return { review, next, scope: hash([p.id, review, first.instant, due.instant]) }
}

export function reviewMissionSchedule(p, a, coordinator) {
  actionFields(p, a, ['id', 'expectedRevision', 'workers'])
  const row = currentSchedule(p, a.id, a.expectedRevision)
  const { review, scope } = windowFor(p, row, Date.now())
  check(Array.isArray(a.workers) && a.workers.length <= 50, 'Choose up to 50 agents.')
  const expected = new Map()
  for (const owner of a.workers) {
    fields(owner, ['id', 'version'])
    check(typeof owner.id === 'string' && owner.id && !expected.has(owner.id), 'Choose each agent once.')
    expected.set(owner.id, owner.version)
  }
  const pins = versions(p, expected.keys(), coordinator, expected)
  // Scope and owners are separate. Skip can settle the dates even if a
  // reviewed owner was later archived, but an empty owner set cannot launch.
  const owners = hash(pins)
  return { ...review, approval: owners + '.' + hash([scope, owners]) }
}

// Read only immutable fields before checking the launch receipt. Never require
// that a previously committed mission still has active owners or a schedule.
export function readScheduleReview(value) {
  fields(value, ['id', 'revision', 'first', 'through', 'templateId', 'fingerprint', 'approval'])
  const { id, revision, first, through, templateId, fingerprint, approval } = value
  check(typeof approval === 'string' && /^[0-9a-f]{64}\.[0-9a-f]{64}$/.test(approval), changed)
  return { id, revision, first, through, templateId, fingerprint, approval }
}

export function settleSchedule(p, review, coordinator, steps) {
  const row = currentSchedule(p, review.id, review.revision)
  const { review: expected, scope, next } = windowFor(p, row, Date.now())
  const [owners, approval] = review.approval.split('.')
  check(
    Object.entries(expected).every(([field, value]) => review[field] === value) &&
      approval === hash([scope, owners]),
    changed,
  )
  if (steps) {
    const pins = versions(p, new Set(steps.map((s) => s.worker)), coordinator)
    check(
      owners === hash(pins),
      'Agent assignments or settings changed. Review the current agents before launching.',
    )
  }
  const updated = {
    ...row,
    revision: row.revision + 1,
    through: expected.through,
    state: next ? 'active' : 'completed',
    next,
  }
  return p.missionSchedules.map((s) => (s === row ? updated : s))
}
