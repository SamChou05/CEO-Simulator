import { useMemo } from 'react'
import { threadKey } from './attention/signals.mjs'
import { useLocalText } from './localDrafts'
import { currentTask } from './model'
import { uniqueById } from './records'
import type { Project, Task, Worker } from './types'

export const parentId = (worker: Worker) => worker.parentThread ?? worker.forkPoint?.worker

function names(raw: string): Record<string, string> {
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {}
  return {}
}
export function useThreadNames() {
  const { text, updateText, temporary } = useLocalText('relay:thread-names:v1')
  const saved = useMemo(() => names(text), [text])
  function rename(project: Project, worker: Worker, value: string) {
    updateText((raw) => {
      const next = names(raw)
      const key = threadKey(project, worker.id)
      if (value.trim()) next[key] = value.trim()
      else delete next[key]
      return JSON.stringify(next)
    })
  }
  return { saved, rename, temporary }
}

// Only use assignments and explicit goals. Private conversations, peer
// messages and unsent text never become navigation labels.
export function threadTopics(p: Project, saved: Record<string, string>) {
  const tasks = new Map<string, Task[]>()
  for (const task of p.tasks) {
    const list = tasks.get(task.worker) ?? []
    list.push(task)
    tasks.set(task.worker, list)
  }
  const topics = new Map<string, string>()
  for (const worker of uniqueById(p.workers)) {
    const title = saved[threadKey(p, worker.id)]
    const owned = tasks.get(worker.id) ?? []
    const current = currentTask({ ...p, tasks: owned }, worker)
    const latest = owned.reduce<Task | undefined>(
      (last, t) => (t.status !== 'cancelled' && (!last || last.at < t.at) ? t : last),
      undefined,
    )
    const source = current?.title || worker.goal?.text || latest?.title
    const first = source
      ?.trim()
      .split(/\n|[.!?]\s/, 1)[0]
      .replace(/^#+\s+|^(?:(?:can|could|would) you )?(?:please )?/i, '')
      .replace(/\s+/g, ' ')
      .trim()
    const auto = first && first.length > 72 ? first.slice(0, 71).replace(/\s+\S*$/, '') + '…' : first
    const label = (typeof title === 'string' && title.trim()) || auto
    if (label && label !== worker.name) topics.set(worker.id, label)
  }
  return topics
}

// Only follow unambiguous links within this visible project. Children of
// hidden or archived parents remain accessible as roots. Break malformed
// cycles instead of dropping the entire group.
export function outline(workers: Worker[]) {
  const ids = new Map(uniqueById(workers).map((w) => [w.id, w]))
  const parents = new Map<Worker, Worker>()
  const children = new Map<Worker, Worker[]>()
  for (const worker of ids.values()) {
    const parent = ids.get(parentId(worker) ?? '')
    if (!parent) continue
    let cursor: Worker | undefined = parent
    while (cursor && cursor !== worker) cursor = parents.get(cursor)
    if (cursor) continue
    parents.set(worker, parent)
    const group = children.get(parent) ?? []
    group.push(worker)
    children.set(parent, group)
  }
  const roots = workers.filter((w) => !parents.has(w))
  function rows(collapsed: (w: Worker) => boolean) {
    const result: { worker: Worker; depth: number; count: number; closed: boolean }[] = []
    const stack = roots.map((worker) => ({ worker, depth: 0 })).reverse()
    while (stack.length) {
      const { worker, depth } = stack.pop()!
      const group = children.get(worker) ?? []
      const closed = !!group.length && collapsed(worker)
      result.push({ worker, depth, count: group.length, closed })
      if (!closed)
        for (let i = group.length - 1; i >= 0; i--) stack.push({ worker: group[i], depth: depth + 1 })
    }
    return result
  }
  return { children, parents, rows }
}
