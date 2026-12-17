import { identifier } from '../../server/attempt-evidence.mjs'
import { statuses } from '../model'
import { unique } from '../records'
import type { Panel, Task } from '../types'
import type { Pair } from './connections'
import { directedMessage } from './mapMessage'
import { receiptContext } from './mapReceiptContext'
import { waitGraph, type WaitSource } from './waitGraph'

type Destination = {
  label: string
  hint: string
  panel: Panel
  recipient?: string
}

type WaitPath = {
  key: string
  names: string[]
  task: Task
  target: Destination
  priority: number
}

export function mapWaitPaths({ project: p, scope }: WaitSource, pairs: Pair[]) {
  if (p.activityStale || p.storageHold || !identifier(p.id)) return []
  if (scope && unique(p.missions ?? [], scope.mission.id) !== scope.mission) return []
  const links = pairs.flatMap((pair) =>
    pair.links.filter((link) => link.waits?.length || link.message?.kind === 'question'),
  )
  if (!links.length) return []
  const graph = waitGraph({ project: p, scope }, links, true)
  const roots = new Set(graph.edges.keys())
  const incoming = new Set<Task>()
  for (const group of graph.edges.values()) {
    for (const task of group.keys()) incoming.add(task)
  }

  // Only the question sent by this waiting assignment can extend its path.
  // The recipient's own work tells us nothing about what happens next.
  const questions = new Map<Task, Destination[]>()
  let context: ReturnType<typeof receiptContext> | undefined
  for (const { message: m, receipt, target } of links) {
    if (
      !m?.task ||
      !receipt ||
      m.kind !== 'question' ||
      m.state === 'acted' ||
      m.actedAt != null ||
      m.result != null ||
      m.createdByUser ||
      m.defer ||
      m.replyTo ||
      m.resume ||
      !directedMessage(m) ||
      graph.messages.get(m.id) !== m ||
      target.kind !== 'message' ||
      target.id !== m.id
    )
      continue
    const task = graph.tasks.get(m.task)
    const recipient = graph.workers.get(m.to)
    if (task?.status !== 'waiting' || task.worker !== m.from || !recipient || recipient.archived) continue
    context ??= receiptContext(p, undefined, scope)
    if (!context(m)?.related) continue
    roots.add(task)
    if (!questions.has(task)) questions.set(task, [])
    questions.get(task)!.push({
      recipient: recipient.name,
      panel: target,
      label: receipt.state === 'sent' ? 'Awaiting delivery' : receipt.text,
      hint: m.text,
    })
  }

  const paths: WaitPath[] = []
  const covered = new Set<Task>()
  // Start upstream. A → B → C already includes B → C. Visit remaining
  // roots for loops and long paths that didn't fit in the first trace.
  for (const root of [...roots].sort((a, b) => Number(incoming.has(a)) - Number(incoming.has(b)))) {
    if (covered.has(root)) continue
    const { rows } = graph.trace([root])
    const parents = new Set(rows.map((row) => row.parent))
    for (const [i, row] of rows.entries()) {
      const { task, review } = row
      covered.add(task)
      const asks = questions.get(task)
      const endpoint = row.parent && (!parents.has(i + 1) || row.stop)
      if (!endpoint && !asks) continue
      const branch = [row]
      while (branch[0].parent) branch.unshift(rows[branch[0].parent - 1])
      function add(target: Destination, priority: number) {
        const names = branch
          .filter((step, j) => !j || step.task.worker !== branch[j - 1].task.worker)
          .map((step) => step.name)
        if (target.recipient) names.push(target.recipient)
        paths.push({
          key: JSON.stringify([branch.map((step) => step.task.id), target.panel.kind, target.panel.id]),
          task: root,
          names,
          target,
          priority,
        })
      }
      for (const question of asks ?? []) add(question, 1)
      if (!endpoint) continue
      if (review) add(review, 0)
      else if (!asks || row.stop) {
        const relation = branch.find(
          (step) => step.relation === 'Shared files' || step.relation === 'External prerequisite',
        )
        const label = row.stop ?? relation?.relation ?? statuses[task.status]
        add({ label, hint: task.title, panel: { kind: 'task', id: task.id } }, 2)
      }
    }
  }
  return paths.sort((a, b) => a.priority - b.priority || b.names.length - a.names.length)
}
