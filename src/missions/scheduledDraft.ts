import type { MissionSchedule, ScheduleReview } from '../../server/missions/schedules.mjs'
import type { Project } from '../types'
import { instantiate, readPlan, type Plan, type Template } from './plan'
import { standalonePlan } from './ReuseLayout'

export const scheduledId = () => 'scheduled_' + crypto.randomUUID()
export const scheduledSlot = (project: string, id: string, revision: number) =>
  'relay:missions:review:' + JSON.stringify([project, id, revision])
export const scheduledPlan = (template: Template) => ({ ...instantiate(template), missionId: scheduledId() })

export function readScheduledPlan(text: string) {
  const plan = readPlan(text)
  return plan &&
    /^scheduled_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(plan.missionId)
    ? standalonePlan(plan)
    : undefined
}

// The host separately checks these settings against its own snapshot before
// issuing an approval, then again in the transaction that consumes it.
export function owners(p: Project, plan?: Plan) {
  const result = []
  for (const id of new Set(plan?.steps.map((s) => s.worker))) {
    const matches = p.workers.filter((w) => w.id === id)
    const [worker] = matches
    if (matches.length !== 1 || worker.archived || !worker.scheduleVersion) return
    result.push({ id, version: worker.scheduleVersion })
  }
  return result
}

export function covers(review: ScheduleReview, schedule: MissionSchedule) {
  return (
    review?.id === schedule.id &&
    review.revision === schedule.revision &&
    review.fingerprint === schedule.fingerprint &&
    review.templateId === schedule.templateId &&
    review.first === schedule.next?.date &&
    typeof review.through === 'string' &&
    review.through >= review.first &&
    !!review.approval
  )
}
