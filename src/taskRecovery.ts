import { useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { readableDecision } from '../server/decision-gates.mjs'
import { draftOwner, ownsDraft } from './taskDraftScope'
import type { TaskContent } from './TaskTemplates'
import { unique } from './records'
import type { Panel, Project, Snapshot } from './types'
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
  matchingTask?: string
}
export type TaskRecovery = {
  pristine: boolean
  matchingTask?: string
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

// A brief pin contributes just an ID and revision. Other source-backed
// drafts have their own lifetime and receipt rules.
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
  if (!entry) return panel.firstDraft?.created
  return () => {
    accepted.add(entry.draft)
    const stored = saved.find((row) => row.draft === entry.draft)
    if (stored) forget(stored)
    entry.draft.created?.()
  }
}

function binding(p: Project, d: SavedDraft) {
  const owner = draftOwner(p, d.worker)
  if (!owner || owner.key !== d.reviewedOwner?.key || owner.version !== d.reviewedOwner.version) return ''
  const tasks = []
  for (const id of d.deps) {
    const task = unique(p.tasks, id)
    if (!task || task.status === 'cancelled') return ''
    tasks.push([id, task.assignmentVersion, task.title, task.worker])
  }
  for (const ref of d.decisionRefs) {
    const n = unique(p.notes, ref.id)
    if (!n || !readableDecision(n) || n.withdrawn || (n.revision ?? 1) !== ref.revision) return ''
  }
  return JSON.stringify(tasks)
}

// New task uses its request key as the task ID. Edits can leave several
// attempts on a draft, and the assignment itself may since have changed.
function matchingTask(p: Project, draft: SavedDraft) {
  if (!draft.attempts.size) return
  const keys = new Set(draft.attempts.values())
  if (keys.size !== draft.attempts.size) return
  const matches = p.tasks.filter((task) => keys.has(task.id))
  if (matches.length === 1) return matches[0].id
}

export function useTaskRecovery(
  p: Project | undefined,
  panel: Panel,
  draft: SavedDraft,
  restore: (entry: SavedDraft) => void,
  snapshot?: Snapshot,
): TaskRecovery | undefined {
  const first = useRef(draft)
  const origin = useRef({ project: p?.id, cwd: p?.cwd })
  const pin = panel.decisionPin
  const rows = useSyncExternalStore(subscribe, () => saved)
  const eligible =
    p &&
    p.cwd &&
    p.id === origin.current.project &&
    p.cwd === origin.current.cwd &&
    ownsDraft(p, panel, snapshot) &&
    // An explicit reselection can change the revision, never the source.
    (!pin || draft.decisionRefs.some((ref) => ref.id === pin.id)) &&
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
    // A stale snapshot can preserve typed text but cannot authorize a new
    // owner or requirement. Unverified choices remain available as copy only.
    const stale = p.activityStale || p.storageHold
    const sameSelection =
      prior?.draft.worker === draft.worker &&
      prior.draft.deps === draft.deps &&
      prior.draft.decisionRefs === draft.decisionRefs
    current.set(panel, {
      id: String(++sequence),
      scope,
      draft,
      at: Date.now(),
      agent: stale && sameSelection ? prior.agent : (name ?? 'Agent unavailable'),
      binding: stale ? (sameSelection ? prior.binding : '') : binding(p, draft),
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

  // A brief shortcut can contribute a draft but can never replace its
  // reviewed decision with an unrelated saved assignment.
  if (!scope || !p || p.storageHold || p.activityStale) return
  const pristine = draft === first.current
  const available =
    pin || panel.firstDraft ? [] : rows.filter((row) => row.scope === scope && row.draft !== draft)
  const valid = (row: Entry) =>
    (!row.draft.handoff || row.draft.handoff.current()) &&
    row.binding &&
    row.binding === binding(p, row.draft)
  return {
    pristine,
    matchingTask: snapshot && matchingTask(p, draft),
    items: available.map((row) => ({
      id: row.id,
      agent: row.agent,
      at: row.at,
      content: row.draft.content,
      dependencies: row.draft.deps.length,
      decisions: row.draft.decisionRefs.length,
      submitted: row.draft.attempts.size > 0,
      matchingTask: snapshot && matchingTask(p, row.draft),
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
