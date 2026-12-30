import { useLayoutEffect, useState, useRef } from 'react'
import { taskEdit, type TaskHandoff } from './firstAssignmentTask'
import { pendingTaskReceipt, useTaskRecovery } from './taskRecovery'
import type { DecisionRef, Panel, TaskEvidence, Delegation, Project, Snapshot } from './types'
import { currentDraftProject, draftOwner, standaloneTask } from './taskDraftScope'
import type { TaskContent } from './TaskTemplates'

type Draft = {
  claudeHandoff?: boolean
  completionUpdate?: import('./details/taskUpdateChoice').UpdateChoice
  worker: string
  content: TaskContent
  deps: string[]
  codeDeps: string[]
  decisionRefs: DecisionRef[]
  acceptedRefs: DecisionRef[]
  assignmentVersion?: string
  // Edit-only. Keep the user's text when toggling goal-only, and out of reusable TaskContent.
  revision?: { original: string; text: string; goalOnly: boolean }
  fileEvidence?: Panel['fileEvidence']
  evidence?: TaskEvidence | null
  confirmedScope?: string
  github?: Panel['github']
  linked: boolean
  requireCheck: boolean
  checkAfterDelegationFor?: string
  checkGeneration: string | null
  policy: {
    mode: Delegation['mode']
    limit: string
    selected: { id: string; name: string; key?: string }[]
    copy?: { id: string; version?: string; shortlist: boolean }
  }
  delegate: boolean
  planOnly: boolean
  turnCeiling?: string
}

// Keep edits while navigating back to a source tool. Forget them when the
// tool closes. File excerpts, review text and terminal output stay in memory.
export type SavedDraft = Draft & {
  handoff?: TaskHandoff
  attempts: Map<string, string>
  reviewedOwner?: ReturnType<typeof draftOwner> | null
  created?: () => void
}
const drafts = new WeakMap<Panel, Map<string, SavedDraft>>()

function draftKey(panel: Panel) {
  if (panel.id || !(panel.contextDraft || panel.reviewDraft)) return ''
  return JSON.stringify([
    panel.worker,
    panel.file,
    panel.contextDraft,
    panel.evidenceKind,
    panel.replySource,
    panel.reviewDraft,
    panel.github,
    panel.fileEvidence,
    panel.previewCheck?.key,
  ])
}

// Capture the submitted version before the POST. Back may unmount the form
// and a newer edit to the same source must survive the old receipt.
export function taskReceipt(parent: Panel | undefined, panel: Panel) {
  const pending = pendingTaskReceipt(panel)
  if (pending) return pending
  const cache = parent && drafts.get(parent)
  if (!cache) return
  const key = draftKey(panel)
  const sent = cache.get(key)
  if (!sent) return
  return () => {
    if (cache.get(key) === sent) cache.delete(key)
  }
}

export function useTaskDraft(
  parent: Panel | undefined,
  panel: Panel,
  project: Project,
  snapshot: Snapshot | undefined,
  initial: Draft,
) {
  const [key] = useState(() => (parent ? draftKey(panel) : ''))
  // A visit back to a source tool can reopen a cached, already edited draft.
  // Compare against the original source, not the contents of that cache.
  const [source] = useState(() => ({ content: initial.content, evidence: initial.evidence?.text }))
  // Only opening the form or choosing an agent reviews its authority.
  // Typing, policy resets and restoring a saved draft must not refresh it.
  function reviewOwner(worker: string) {
    if (project.demo || !standaloneTask(panel)) return
    return currentDraftProject(project, panel, snapshot) ? (draftOwner(project, worker) ?? null) : null
  }
  const [draft, set] = useState<SavedDraft>(
    () =>
      (key && parent && drafts.get(parent)?.get(key)) || {
        ...initial,
        handoff: panel.firstDraft?.handoff,
        attempts: panel.firstDraft?.attempts ?? new Map(),
        created: panel.firstDraft?.created,
        reviewedOwner: reviewOwner(initial.worker),
        ...panel.firstDraft?.handoff.edit,
      },
  )
  const lastEdit = useRef(draft)
  useLayoutEffect(() => {
    const first = draft.handoff
    if (!first || draft === lastEdit.current || first.edit?.receipt) return
    lastEdit.current = draft
    void first.save(taskEdit(draft))
  }, [draft])
  useLayoutEffect(() => {
    if (!parent || !key) return
    const cache = drafts.get(parent) ?? new Map<string, SavedDraft>()
    cache.delete(key)
    cache.set(key, draft)
    if (cache.size > 8) cache.delete(cache.keys().next().value!)
    drafts.set(parent, cache)
  }, [draft, parent, key])
  const update = (change: Partial<Draft>) => set((d) => ({ ...d, ...change }))
  const setWorker = (worker: string) => {
    const reviewedOwner = reviewOwner(worker)
    set((d) => ({ ...d, worker, delegate: false, claudeHandoff: false, reviewedOwner }))
  }
  const selected = draft.reviewedOwner
  const ownerChanged =
    selected !== undefined && (!selected || selected.key !== draftOwner(project, draft.worker)?.key)
  const confirmSettings = () => {
    const reviewedOwner = reviewOwner(draft.worker)
    if (selected && reviewedOwner?.key === selected.key)
      set((d) => (d === draft ? { ...d, reviewedOwner } : d))
  }
  const setContent = (content: TaskContent) =>
    update({ content, ...(draft.content.files !== content.files && { confirmedScope: undefined }) })
  const select = (task: string, include: boolean, code: boolean) =>
    set((current) => {
      const deps = current.deps.filter((id) => id !== task)
      const codeDeps = current.codeDeps.filter((id) => id !== task)
      if (include) deps.push(task)
      if (code && include) codeDeps.push(task)
      return { ...current, deps, codeDeps }
    })
  // Reading a task is not the start of an edit session. Begin or reload
  // from the latest *entire* assignment, leaving a live draft alone.
  const reload = () => set({ ...initial, attempts: draft.attempts })
  const stale =
    initial.assignmentVersion !== draft.assignmentVersion ||
    initial.revision?.original !== draft.revision?.original
  const recovery = useTaskRecovery(project, panel, draft, set, snapshot)
  const changedSource =
    !panel.id &&
    draft.reviewedOwner === undefined &&
    (draft.content.title !== source.content.title ||
      draft.content.context !== source.content.context ||
      draft.content.files !== source.content.files ||
      draft.content.expected !== source.content.expected ||
      draft.evidence?.text !== source.evidence)
  return {
    ...draft,
    draft,
    stale,
    recovery,
    changedSource,
    ownerChanged,
    confirmSettings,
    reload,
    update,
    select,
    setWorker,
    setContent,
  }
}
