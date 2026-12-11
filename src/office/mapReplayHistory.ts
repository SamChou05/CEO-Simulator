import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { messageTaskIds, type MissionScope } from '../missions/scope'
import type { MissionProject } from '../missions/plan'
import { unique, uniqueById } from '../records'
import type { Pair } from './connections'
import { compareMessageTime, directedMessage } from './mapMessage'
import { replayTaskKey } from './taskTrace'

// Resolve the full, in-scope history only when replay is requested. The
// replay cursor tracks an exchange, not an index into a changing snapshot.
export function history(p: MissionProject, visible: Pair[], scope?: MissionScope) {
  if (!identifier(p.id) || p.activityStale || p.storageHold) return []
  if (scope && unique(p.missions ?? [], scope.mission.id) !== scope.mission) return []
  const ids = new Set(uniqueById(p.messages))
  const tasks = new Map(
    uniqueById(p.tasks)
      .filter((t) => !scope || scope.tasks.has(t.id))
      .map((t) => [t.id, t]),
  )
  const origins = messageTaskIds(p.messages)
  const roster = new Set(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => w.id),
  )
  const frames = visible.flatMap((pair) =>
    pair.links.flatMap((link) => {
      const m = link.message
      if (
        !m ||
        !ids.has(m) ||
        !directedMessage(m) ||
        !roster.has(link.a) ||
        !roster.has(link.b) ||
        (scope && !scope.messages.has(m.id))
      )
        return []
      const token = JSON.stringify([m.id, m.from, m.to, m.kind, m.at])
      const task = tasks.get(origins.get(m.id) ?? '')
      return [
        {
          token,
          link,
          message: m,
          pair: { key: pair.key, links: [link] },
          task,
          taskKey: task ? replayTaskKey(task) : undefined,
        },
      ]
    }),
  )
  return frames.sort((a, b) => compareMessageTime(a.message, b.message))
}

export type Frames = ReturnType<typeof history>

// A task's current files include later edits. Only the files field saved
// with this send can describe its references. A reply can inherit another
// task's budget, so require the sender's own assignment for check history.
function checkAtSend({ task, message }: Frames[number]) {
  if (
    !task ||
    !identifier(task.id) ||
    message.task !== task.id ||
    task.worker !== message.from ||
    message.replyTo ||
    message.resume ||
    !timestamp(task.at) ||
    !Array.isArray(task.checkRuns)
  )
    return
  // Runs are appended in dispatch order. Never fall back to an earlier
  // pass if the run underway at this message has no known outcome yet.
  let index = task.checkRuns.length - 1
  while (index >= 0 && task.checkRuns[index]?.startedAt > message.at) index--
  const run = task.checkRuns[index]
  if (
    !run ||
    !identifier(run.id) ||
    unique(task.checkRuns, run.id) !== run ||
    run.worker !== message.from ||
    !timestamp(run.startedAt) ||
    task.at > run.startedAt ||
    !run.endedAt ||
    !timestamp(run.endedAt) ||
    run.startedAt > run.endedAt ||
    run.endedAt > message.at ||
    typeof run.name !== 'string' ||
    !run.name.trim() ||
    (run.status === 'passed' && (run.code !== 0 || run.signal || run.reason)) ||
    !['passed', 'failed', 'timedOut', 'cancelled', 'interrupted', 'stale'].includes(run.status)
  )
    return
  return {
    task: task.id,
    id: run.id,
    name: run.name,
    status: run.status === 'timedOut' ? 'timed out' : run.status,
    at: run.endedAt,
  }
}

export function replaySteps(frames: Frames) {
  return frames.map((frame) => {
    const files = frame.message.files
    return {
      ...frame,
      files: typeof files === 'string' && files.length <= 4096 ? files.trim() : '',
      check: checkAtSend(frame),
    }
  })
}

export type ReplaySteps = ReturnType<typeof replaySteps>
