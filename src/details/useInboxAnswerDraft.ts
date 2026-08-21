import { useLayoutEffect, useRef, useState } from 'react'
import type { Issue, Project } from '../types'
import { usePanel } from './context'

type Question = Issue & { method?: string; request?: string | number; op?: string }

// Only ordinary Relay questions opt in. New fields (including any structured
// prompts, secrets or approval metadata) default to panel-local state.
const fields = new Set(
  'id kind worker task title reason recommendation at closed method request op answerVersion'.split(' '),
)
const maxLength = 16_384
const lifetime = 30 * 60 * 1000
const maxDrafts = 20

function unique<T extends { id: string }>(items: T[], id: string) {
  const matches = items.filter((item) => item.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

export function inboxAnswerScope(p: Project, i: Question) {
  if (
    i.kind !== 'question' ||
    i.closed ||
    !p.id ||
    !i.id ||
    !i.worker ||
    typeof i.title !== 'string' ||
    !i.title.trim() ||
    Object.keys(i).some((field) => !fields.has(field)) ||
    (i.method != null && i.method !== 'relay') ||
    unique(p.issues, i.id) !== i
  )
    return ''
  const w = unique(p.workers, i.worker)
  if (!w || w.archived || w.run?.stop || w.run?.finishing) return ''
  const t = i.task != null ? unique(p.tasks, i.task) : undefined
  if (i.task != null && (!t || t.worker !== w.id || t.status !== 'blocked')) return ''

  // A live relay_decide belongs to one precise turn, including request zero.
  // Imported final answers instead unblock an idle worker's assignment.
  if (i.request != null) {
    if (p.demo || i.method !== 'relay' || !w.run?.turn || w.run.task !== i.task) return ''
  } else if (!p.demo && (!t || w.run)) return ''

  const scope = JSON.stringify([
    [p.id, !!p.demo, p.cwd, p.branch],
    [i.id, i.at, i.title, i.reason, i.recommendation, i.method, i.request, i.op, i.answerVersion],
    [w.id, w.name, w.role, !!w.lead, w.codex, w.cwd, w.branch, w.run?.turn],
    [t?.id, t?.attempts?.at(-1)?.id, t?.assignmentVersion],
  ])
  return scope.length <= maxLength ? scope : ''
}

type Draft = { text: string }
type Entry = { project: string; issue: string; draft: Draft; expires: number; timer: number }
const drafts = new Map<string, Entry>()
const listeners = new Set<(scope: string, draft: Draft) => void>()
const resolved = { text: '' }

function forget(scope: string) {
  const entry = drafts.get(scope)
  if (entry) {
    clearTimeout(entry.timer)
    drafts.delete(scope)
  }
}

// Expiration and eviction drop the navigation copy without erasing an active editor.
function remember(scope: string, project: string, issue: string, draft: Draft) {
  forget(scope)
  if (draft.text && draft.text.length <= maxLength) {
    if (drafts.size >= maxDrafts) forget(drafts.keys().next().value!)
    drafts.set(scope, {
      project,
      issue,
      draft,
      expires: Date.now() + lifetime,
      timer: window.setTimeout(() => forget(scope), lifetime),
    })
  }
  listeners.forEach((listener) => listener(scope, draft))
}

// Call for each accepted snapshot, including when the Inbox is not mounted.
export function pruneInboxAnswerDrafts(projects: Project[]) {
  for (const [scope, entry] of drafts) {
    const project = unique(projects, entry.project)
    const issue = project && unique(project.issues, entry.issue)
    if (!project || !issue || inboxAnswerScope(project, issue) !== scope) {
      // Also clear mounted editors if React batches a change and a reversal.
      remember(scope, entry.project, entry.issue, issue?.closed ? resolved : { text: '' })
    } else if (entry.expires <= Date.now()) forget(scope)
  }
}

// IssueDetail keys the editor by scope. The only state shared across mounts
// is the unsent text, never a confirmation, a pending operation or a tool answer.
export function useInboxAnswerDraft(scope: string, i: Issue) {
  const { p, act, close, foreground } = usePanel()
  const [draft, setDraft] = useState<Draft>(() => {
    const entry = drafts.get(scope)
    return entry && entry.expires > Date.now() ? entry.draft : { text: '' }
  })
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  const active = useRef(false)
  const current = useRef(draft)

  useLayoutEffect(() => {
    active.current = foreground !== false
    return () => {
      active.current = false
    }
  }, [foreground])

  useLayoutEffect(() => {
    if (!scope) return
    const receive = (key: string, next: Draft) => {
      if (key !== scope) return
      current.current = next
      setDraft(next)
    }
    listeners.add(receive)
    return () => {
      listeners.delete(receive)
    }
  }, [scope])

  function edit(text: string) {
    if (scope) remember(scope, p.id, i.id, { text })
    else setDraft({ text })
  }

  async function send() {
    if (!scope || sending.current || current.current !== draft || !draft.text.trim()) return
    sending.current = true
    setPending(true)
    try {
      // Panel.run skips its success callback after a search jump. A receipt
      // must still retire the submitted revision, even after unmount.
      await act('resolve', {
        id: i.id,
        answer: draft.text.trim(),
        ...(i.answerVersion && { expectedAnswerVersion: i.answerVersion }),
      })
      const unchanged = current.current === draft || current.current === resolved
      if (drafts.get(scope)?.draft === draft) remember(scope, p.id, i.id, resolved)
      if (active.current && unchanged) close()
    } catch {
      // The app shows the error. Keep this answer available to retry.
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return { text: draft.text, edit, pending, send, oversized: !!scope && draft.text.length > maxLength }
}
