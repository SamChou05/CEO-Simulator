import type { Task } from '../types'

// Capture exactly the queue the developer saw, including changes to a
// different assignment that kept its ID and position.
export function moveRequest(task: Task, queue: Task[], position: number) {
  return {
    id: task.id,
    worker: task.worker,
    position,
    expectedQueue: queue.map((row) => [row.id, row.assignmentVersion ?? null]),
  }
}
