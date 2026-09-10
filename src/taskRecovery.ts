import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import type { TaskContent } from './TaskTemplates'
import { unique } from './records'
import type { Panel, Project } from './types'
import type { SavedDraft } from './useTaskDraft'

export type UnsentTask = {
  id: string
  at: number
  agent: string
  content: TaskContent
  dependencies: number
  decisions: number
  reason?: string
  submitted?: boolean
}
export type TaskRecovery = {
  pristine: boolean
  items: UnsentTask[]
  resume: (id: string) => boolean
  discard: (id: string) => boolean
}

type Entry = {
  id: string
  at: number
  agent: string
  scope: string
  draft: SavedDraft
  binding: string
}

// Keep only ordinary, user-authored assignments in this tab's memory.
// Existing source-backed drafts have their own lifetime and receipt rules.
const current = new WeakMap<Panel, Entry>()
const accepted = new WeakSet<SavedDraft>()
const listeners = new Set<() => void>()
let saved: Entry[] = []
let sequence = 0

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function publish(rows: Entry[]) {
  saved = rows
  for (const notify of listeners) notify()
}
function forget(row: Entry) {
  if (!saved.includes(row)) return false
  publish(saved.filter((item) => item !== row))
  return true
}
function remember(entry: Entry) {
  const { content } = entry.draft
  if (
    accepted.has(entry.draft) ||
    ![content.title, content.context, content.expected, content.files].some((s) => s.trim())
  )
    return
  let count = 1
  const rest = saved.filter((row) => row.draft !== entry.draft && (row.scope !== entry.scope || ++count <= 8))
  publish([entry, ...rest].slice(0, 64))
}

// Capture the actual object before submission. A late success can retire
// this version without deleting a subsequent edit of the restored draft.
export function pendingTaskReceipt(panel: Panel) {
  const entry = current.get(panel)
  if (!entry) return
  return () => {
    accepted.add(entry.draft)
    const stored = saved.find((row) => row.draft === entry.draft)
    if (stored) forget(stored)
  }
}

function binding(p: Project, d: SavedDraft) {
  const w = unique(p.workers, d.worker)
  if (!w || w.archived) return ''
  const tasks = []
  for (const id of d.deps) {
    const task = unique(p.tasks, id)
    if (!task || task.status === 'cancelled') return ''
    tasks.push([id, task.assignmentVersion, task.title, task.worker])
  }
  for (const ref of d.decisionRefs) {
    const n = unique(p.notes, ref.id)
    if (!n?.decision || n.withdrawn || (n.revision ?? 1) !== ref.revision) return ''
  }
  return JSON.stringify([
    p.branch,
    w.id,
    w.accountId ?? 'default',
    w.name,
    w.role,
    w.cwd,
    w.branch,
    w.lead,
    w.missionVersion,
    tasks,
  ])
}

export function useTaskRecovery(
  p: Project | undefined,
  panel: Panel,
  draft: SavedDraft,
  restore: (entry: SavedDraft) => void,
): TaskRecovery | undefined {
  const first = useRef(draft)
  const rows = useSyncExternalStore(subscribe, () => saved)
  const eligible =
    p &&
    !p.demo &&
    p.cwd &&
    panel.kind === 'task' &&
    Object.entries(panel).every(
      ([key, value]) => value === undefined || ['kind', 'worker', 'project', 'frameId'].includes(key),
    ) &&
    draft.evidence === undefined &&
    !draft.github &&
    !draft.fileEvidence
  const scope = eligible ? JSON.stringify([p.id, p.cwd]) : undefined
  // Record the last edit, not a later snapshot of the project's owners.
  useLayoutEffect(() => {
    if (!scope || !p || draft === first.current) {
      current.delete(panel)
      return
    }
    const prior = current.get(panel)
    if (prior?.draft === draft && prior.scope === scope) return
    const owner = unique(p.workers, draft.worker)
    const name =
      owner && p.workers.some((other) => other !== owner && other.name === owner.name)
        ? owner.name + ' · ' + owner.id
        : owner?.name
    current.set(panel, {
      id: String(++sequence),
      scope,
      draft,
      at: Date.now(),
      agent: name ?? 'Agent unavailable',
      binding: binding(p, draft),
    })
  }, [panel, scope, p, draft])
  useLayoutEffect(
    () => () => {
      const entry = current.get(panel)
      if (entry) {
        current.delete(panel)
        remember(entry)
      }
    },
    [panel],
  )

  if (!scope || !p) return
  const pristine = draft === first.current
  const available = rows.filter((row) => row.scope === scope && row.draft !== draft)
  const valid = (row: Entry) => row.binding && row.binding === binding(p, row.draft)
  return {
    pristine,
    items: available.map((row) => ({
      id: row.id,
      agent: row.agent,
      at: row.at,
      content: row.draft.content,
      dependencies: row.draft.deps.length,
      decisions: row.draft.decisionRefs.length,
      submitted: row.draft.attempts.size > 0,
      reason: valid(row)
        ? undefined
        : 'The agent, checkout or requirements changed. Copy the text into a new task and review its settings.',
    })),
    discard(id) {
      const row = available.find((row) => row.id === id)
      return !!row && forget(row)
    },
    resume(id) {
      const row = available.find((row) => row.id === id)
      if (!pristine || !row || !valid(row) || !forget(row)) return false
      restore(row.draft)
      return true
    },
  }
}
