import { useLayoutEffect, useState } from 'react'
import type { DecisionRef, Panel, TaskEvidence } from './types'
import type { TaskContent } from './TaskTemplates'

type Draft = {
  worker: string
  content: TaskContent
  deps: string[]
  codeDeps: string[]
  decisionRefs: DecisionRef[]
  acceptedRefs: DecisionRef[]
  assignmentVersion?: string
  fileEvidence?: Panel['fileEvidence']
  evidence?: TaskEvidence | null
  confirmedScope?: string
  github?: Panel['github']
  linked: boolean
  requireCheck: boolean
  checkGeneration: string | null
  delegate: boolean
  planOnly: boolean
}

// Keep edits while navigating back to a source tool. Forget them when the
// tool closes. File excerpts, review text and terminal output stay in memory.
const drafts = new WeakMap<Panel, Map<string, Draft>>()

export function useTaskDraft(parent: Panel | undefined, panel: Panel, initial: Draft) {
  const [key] = useState(() =>
    parent && !panel.id && (panel.contextDraft || panel.reviewDraft)
      ? JSON.stringify([
          panel.worker,
          panel.file,
          panel.contextDraft,
          panel.evidenceKind,
          panel.replySource && JSON.stringify(panel.replySource),
          panel.reviewDraft,
          panel.github,
          panel.fileEvidence,
          panel.previewCheck?.key,
        ])
      : '',
  )
  const [draft, set] = useState(() => (key && parent && drafts.get(parent)?.get(key)) || initial)
  useLayoutEffect(() => {
    if (!parent || !key) return
    const cache = drafts.get(parent) ?? new Map<string, Draft>()
    cache.delete(key)
    cache.set(key, draft)
    if (cache.size > 8) cache.delete(cache.keys().next().value!)
    drafts.set(parent, cache)
  }, [draft, parent, key])
  const update = (change: Partial<Draft>) => set((d) => ({ ...d, ...change }))
  const setWorker = (worker: string) => update({ worker, delegate: false })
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
  return { ...draft, draft, reload: () => set(initial), update, select, setWorker, setContent }
}
