import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { openPeerIssue, peerExchange, peerEndpoint } from '../../server/peer-exchange.mjs'
import type { Issue, Project, Snapshot } from '../types'
import { usePanel } from './context'
import { pruneReviewDrafts } from './useReviewDraft'

type Question = Issue & { method?: string; request?: string | number; op?: string }

// Only known Relay questions opt in. New fields (including any structured
// prompts, secrets or approval metadata) default to panel-local state.
const fields = new Set(
  'id kind worker task title reason recommendation at closed method request op answerVersion'.split(' '),
)
const peerFields = new Set(
  'id kind worker task title reason at message peerQuestion answerVersion'.split(' '),
)
const maxLength = 16_384
const lifetime = 30 * 60 * 1000
const maxDrafts = 20
const copyLifetime = 5 * 60 * 1000

function unique<T extends { id: string }>(items: T[], id: string) {
  const matches = items.filter((item) => item.id === id)
  return matches.length === 1 ? matches[0] : undefined
}

// The server-issued version covers the actual question and assignment.
// Bind the displayed endpoints as well, without reading either private thread
// or tying an answer to unrelated work the specialist may have started.
function peerScope(p: Project, i: Question, projects?: Project[]) {
  if (
    p.demo ||
    !p.id ||
    !p.cwd ||
    typeof i.title !== 'string' ||
    !i.title.trim() ||
    !projects ||
    unique(projects, p.id) !== p ||
    typeof i.answerVersion !== 'string' ||
    !/^[0-9a-f]{64}$/.test(i.answerVersion) ||
    Object.keys(i).some((field) => !peerFields.has(field))
  )
    return ''
  const exchange = peerExchange(p, i.message)
  if (!exchange || exchange.issue !== i) return ''
  const { asker, specialist, question, task } = exchange
  if (
    asker.threadAccountMismatch ||
    specialist.threadAccountMismatch ||
    (task && (typeof task.assignmentVersion !== 'string' || !task.assignmentVersion.trim()))
  )
    return ''
  const scope = JSON.stringify([
    'peer',
    p.id,
    p.cwd,
    p.branch,
    i.id,
    i.at,
    i.answerVersion,
    question.id,
    question.at,
    question.attempt,
    question.receivedAt,
    peerEndpoint(asker),
    peerEndpoint(specialist),
    task && [task.id, task.at, task.status, task.assignmentVersion, task.attempts?.at(-1)?.id],
  ])
  return scope.length <= maxLength ? scope : ''
}

export function inboxAnswerScope(p: Project, i: Question, projects?: Project[]) {
  if (openPeerIssue(i)) return peerScope(p, i, projects)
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
    [w.id, w.name, w.role, !!w.lead, w.codex, w.cwd, w.branch, w.run?.key, w.run?.turn],
    [t?.id, t?.attempts?.at(-1)?.id, t?.assignmentVersion],
  ])
  return scope.length <= maxLength ? scope : ''
}

// A changed role or assignment can invalidate the answer without replacing
// the question. Keep only a read-only copy, tied to the original request.
function requestKey(p: Project, i: Question, scope: string) {
  // Peer answers must never surface as outdated copies on a changed exchange.
  if (openPeerIssue(i)) return scope
  const w = p.workers.find((worker) => worker.id === i.worker)
  const task = p.tasks.find((task) => task.id === i.task)
  return JSON.stringify([
    [p.id, !!p.demo, p.cwd, p.branch],
    [i.id, i.at, i.title, i.method, i.request, i.op],
    [i.worker, w?.codex, w?.cwd, w?.branch, w?.run?.key, w?.run?.turn],
    [i.task, task?.attempts?.at(-1)?.id],
  ])
}

type Draft = { text: string }
type Entry = { project: string; issue: string; request: string; draft: Draft; expires: number; timer: number }
const drafts = new Map<string, Entry>()
const copies = new Map<string, Entry>()
const listeners = new Set<(scope: string, draft: Draft) => void>()
const resolved = { text: '' }
const copyListeners = new Set<() => void>()

function currentCopy(request: string) {
  const copy = copies.get(request)
  return copy && copy.expires > Date.now() ? copy : undefined
}

function forget(cache: Map<string, Entry>, key: string) {
  const entry = cache.get(key)
  if (!entry) return
  clearTimeout(entry.timer)
  cache.delete(key)
  if (cache === copies) copyListeners.forEach((notify) => notify())
}

function keep(cache: Map<string, Entry>, key: string, entry: Omit<Entry, 'timer'>) {
  forget(cache, key)
  if (cache.size >= maxDrafts) forget(cache, cache.keys().next().value!)
  const timer = window.setTimeout(() => forget(cache, key), entry.expires - Date.now())
  cache.set(key, { ...entry, timer })
  if (cache === copies) copyListeners.forEach((notify) => notify())
}

// Expiration and eviction drop the navigation copy without erasing an active editor.
function remember(scope: string, project: string, issue: string, request: string, draft: Draft) {
  if (draft.text && draft.text.length <= maxLength) {
    keep(drafts, scope, { project, issue, request, draft, expires: Date.now() + lifetime })
  } else forget(drafts, scope)
  listeners.forEach((listener) => listener(scope, draft))
}

// Call for each accepted snapshot, including when the Inbox is not mounted.
export function pruneInboxAnswerDrafts(snapshot: Snapshot) {
  const { projects } = snapshot
  pruneReviewDrafts(snapshot)
  const now = Date.now()
  for (const cache of [copies, drafts]) {
    for (const [key, entry] of cache) {
      const project = unique(projects, entry.project)
      const issue = project && unique(project.issues, entry.issue)
      const scope = project && issue && inboxAnswerScope(project, issue, projects)
      if (cache === drafts && scope === key) {
        if (entry.expires <= now) forget(drafts, key)
        continue
      }
      const same =
        project &&
        issue &&
        scope &&
        entry.expires > now &&
        requestKey(project, issue, scope) === entry.request
      if (cache === copies) {
        if (!same) forget(copies, key)
      } else {
        if (same && entry.draft.text.trim()) {
          keep(copies, entry.request, { ...entry, expires: Math.min(entry.expires, now + copyLifetime) })
        }
        // Also clear mounted editors if React batches a change and a reversal.
        remember(key, entry.project, entry.issue, entry.request, issue?.closed ? resolved : { text: '' })
      }
    }
  }
}

// The draft cache shares only unsent text. Peer submissions have a separate
// version guard shared with the message receipt.
export function useInboxAnswerDraft(scope: string, i: Issue) {
  const { p, act, close, foreground, peerAnswered } = usePanel()
  const request = useMemo(() => scope && requestKey(p, i, scope), [scope, p, i])
  const [copy, setCopy] = useState(() => currentCopy(request))
  const [draft, setDraft] = useState<Draft>(() => {
    const entry = drafts.get(scope)
    return entry && entry.expires > Date.now() ? entry.draft : { text: '' }
  })
  const [pending, setPending] = useState(false)
  const sending = useRef(false)
  const active = useRef(false)
  const current = useRef(draft)
  // A snapshot can replace a newer input with the resolved sentinel before
  // the POST finishes. The latest edit still determines whether to close.
  const latestEdit = useRef(draft)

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
      if (next !== resolved) latestEdit.current = next
      current.current = next
      setDraft(next)
    }
    const refreshCopy = () => setCopy(currentCopy(request))
    refreshCopy()
    copyListeners.add(refreshCopy)
    listeners.add(receive)
    return () => {
      copyListeners.delete(refreshCopy)
      listeners.delete(receive)
    }
  }, [scope, request])

  function discardCopy() {
    if (copy && copies.get(request) === copy) forget(copies, request)
  }

  function edit(text: string) {
    if (scope) remember(scope, p.id, i.id, request, { text })
    else setDraft({ text })
  }

  async function send(
    check: { begin: () => boolean; settled: (ok?: boolean) => void },
    mode: 'decision' | 'reply' = 'decision',
  ) {
    if (!scope || sending.current || current.current !== draft || !draft.text.trim()) return
    if (mode === 'reply' && (!openPeerIssue(i) || !i.message || !i.answerVersion)) return
    if (!check.begin()) return
    sending.current = true
    setPending(true)
    try {
      // Panel.run skips its success callback after a search jump. A receipt
      // must still retire the submitted revision, even after unmount.
      const answer = draft.text.trim()
      let result
      if (mode === 'reply') {
        result = await act('ack', { id: i.message, result: answer, expectedAnswerVersion: i.answerVersion })
      } else {
        result = await act('resolve', {
          id: i.id,
          answer,
          ...(i.answerVersion && { expectedAnswerVersion: i.answerVersion }),
        })
      }
      check.settled(true)
      const unchanged = latestEdit.current === draft
      if (drafts.get(scope)?.draft === draft) remember(scope, p.id, i.id, request, resolved)
      // A snapshot can invalidate the editor while this request is in flight.
      if (copies.get(request)?.draft === draft) forget(copies, request)
      else discardCopy()
      if (unchanged && openPeerIssue(i) && typeof result === 'string') peerAnswered?.(i, result, mode)
      if (active.current && unchanged) close()
    } catch (error) {
      // An explicit rejection can be corrected in place. A lost response
      // could mean the answer was already saved.
      check.settled((error as { rejected?: boolean })?.rejected ? undefined : false)
    } finally {
      sending.current = false
      setPending(false)
    }
  }

  return {
    text: draft.text,
    edit,
    pending,
    send,
    outdated: copy?.draft.text,
    discardCopy,
    oversized: !!scope && draft.text.length > maxLength,
  }
}
