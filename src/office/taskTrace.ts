import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { messageTaskIds, type MissionScope } from '../missions/scope'
import type { MissionProject } from '../missions/plan'
import { unique, uniqueById } from '../records'
import { live } from '../model'
import type { Task } from '../types'
import { directedMessage } from './mapMessage'
import { mapVisitKey } from './mapVisit'

export const replayTaskKey = (task: Task) => JSON.stringify([task.id, task.at])

// The task can finish or gain new messages while the board loads. Recheck
// the launch and exact assignment, never use a title as the task ID.
export function taskTrace(p: MissionProject, id: string, scope?: MissionScope) {
  if (p.storageHold || p.activityStale || !identifier(p.id) || !identifier(id)) return
  const task = unique(p.tasks, id)
  if (!task || !timestamp(task.at) || !identifier(task.worker)) return
  if (scope && (!scope.tasks.has(id) || unique(p.missions ?? [], scope.mission.id) !== scope.mission)) return
  const people = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived && identifier(w.id))
      .map((w) => w.id),
  )
  if (people.size < 2) return
  const follow = live(task) && people.has(task.worker)
  if (!follow) {
    const roots = messageTaskIds(p.messages)
    const visible = uniqueById(p.messages).some(
      (m) =>
        roots.get(m.id) === id &&
        directedMessage(m) &&
        !!m.from &&
        people.has(m.from) &&
        people.has(m.to) &&
        (!scope || scope.messages.has(m.id)),
    )
    if (!visible) return
  }
  return {
    id,
    follow,
    taskKey: replayTaskKey(task),
    key: JSON.stringify([mapVisitKey(p, scope), p.cwd, id, task.at, task.worker]),
  }
}
export type TaskTrace = NonNullable<ReturnType<typeof taskTrace>>
