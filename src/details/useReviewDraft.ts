import { useLayoutEffect, useRef, useState } from 'react'
import { unique } from '../records'
import { finalCheck } from '../checks/attemptCheck'
import { attemptAccount, profileConflict } from '../../server/accounts/routing.mjs'
import type { Issue, Project, Snapshot } from '../types'
import { usePanel } from './context'
import {
  clearFeedback,
  pruneSavedFeedback,
  feedbackLifetime,
  saveFeedback,
  sensitive,
  unsafeFeedback,
  useFeedbackRecovery,
} from './reviewRecovery'

const fields = new Set(
  'id kind worker task title reason at closed result turn reviewChanges checkRuns'.split(' '),
)
const maxDrafts = 20
const maxIdentity = 80_000

// Key even the panel-only feedback and checkboxes by the actual result.
// An identical reply from another attempt must be reviewed separately.
export function reviewContext(p: Project, i: Issue, snapshot?: Snapshot) {
  const t = unique(p.tasks, i.task)
  const w = unique(p.workers, i.worker)
  const account = attemptAccount(t?.attempts?.at(-1), w)
  const accounts = snapshot?.accounts ?? []
  const profile = account && unique(accounts, account)
  const connection = account === 'default' && !accounts.length ? snapshot : profile
  const attempts = t?.attempts ?? []
  const a = attempts.at(-1)
  const recovered = p.issues.some(
    (source) =>
      source.kind === 'interrupted' &&
      source.recoveredReview === i.id &&
      source.task === i.task &&
      source.worker === i.worker,
  )
  const identity = JSON.stringify([
    [p.id, !!p.demo, p.cwd, p.branch],
    [i.id, i.at, i.title, i.reason, i.turn, i.result, i.reviewChanges, recovered],
    [
      i.worker,
      w?.name,
      w?.role,
      !!w?.lead,
      w?.profileRevision,
      w?.accountId,
      w?.provider,
      w?.threadAccountMismatch,
      w?.codex,
      w?.cwd,
      w?.branch,
    ],
    [i.task, t?.worker, t?.assignmentVersion, t?.at, t?.status],
    [
      a?.id,
      a?.accountId,
      a?.provider,
      a?.worker,
      a?.turn,
      a?.startedAt,
      a?.endedAt,
      a?.cwd,
      a?.status,
      a?.after?.branch,
      a?.after?.revision,
      a?.recoveredAt,
    ],
  ])

  // Only an ordinary, verifiable review opts in. A recovered attempt can
  // also look completed, even after the original hold has been trimmed.
  const ordinary =
    i.kind === 'review' &&
    !i.closed &&
    !!p.id &&
    (!snapshot || unique(snapshot.projects, p.id) === p) &&
    unique(p.issues, i.id) === i &&
    Object.keys(i).every((field) => fields.has(field)) &&
    (i.reviewChanges == null || (Array.isArray(i.reviewChanges) && !i.reviewChanges.length)) &&
    !p.issues.some(
      (other) =>
        other.recoveredReview === i.id ||
        (other !== i &&
          !other.closed &&
          other.task === i.task &&
          ['review', 'interrupted', 'stop'].includes(other.kind)),
    )
  const assignment =
    w &&
    !w.archived &&
    !w.run &&
    !w.threadAccountMismatch &&
    w.provider !== 'claude' &&
    !!connection &&
    !connection.accountChanged &&
    !connection.loginReview &&
    !connection.defaultHomeChanged &&
    !profileConflict(w, profile) &&
    a?.provider !== 'claude' &&
    t &&
    !t.planOnly &&
    !t.subagentGrant?.lead &&
    !t.proposal &&
    t.worker === w.id &&
    t.status === 'blocked' &&
    t.assignmentVersion
  const completed =
    a &&
    unique(attempts, a.id) === a &&
    a.worker === i.worker &&
    a.status === 'completed' &&
    a.recoveredAt == null &&
    a.recoveredItem == null &&
    (i.turn == null || i.turn === a.turn) &&
    a.endedAt &&
    a.endedAt >= a.startedAt &&
    a.endedAt <= i.at
  const eligible =
    ordinary &&
    assignment &&
    completed &&
    identity.length <= maxIdentity &&
    typeof i.result === 'string' &&
    i.result.trim() &&
    t.result === i.result &&
    ![i.title, i.reason, i.result].some(sensitive)
  return { key: eligible ? identity : 'local:' + identity, scope: eligible ? identity : '', recovered }
}

type Draft = { text: string }
type Entry = { project: string; issue: string; draft: Draft; expires: number; timer: number }
const drafts = new Map<string, Entry>()
// Block duplicate submissions for the issue, but lock edits only on the
// submitted review. A replacement result can reuse the same issue ID.
const pending = new Map<string, string>()
const listeners = new Set<(scope: string, next?: Draft) => void>()
const resolved = { text: '' }

function notify(scope: string, next?: Draft) {
  listeners.forEach((receive) => receive(scope, next))
}

function forget(scope: string, erase = true) {
  const entry = drafts.get(scope)
  if (entry) clearTimeout(entry.timer)
  drafts.delete(scope)
  if (erase && entry) clearFeedback(scope)
}

// Keep the expiry callback independent of the component and its snapshot.
function keep(
  scope: string,
  project: string,
  issue: string,
  draft: Draft,
  expires = Date.now() + feedbackLifetime,
) {
  if (drafts.size >= maxDrafts) forget(drafts.keys().next().value!)
  const timer = window.setTimeout(() => forget(scope), Math.max(0, expires - Date.now()))
  drafts.set(scope, { project, issue, draft, expires, timer })
  return expires
}

// Prune even while the panel is closed, before React can batch a change and
// a reversal. Unlike ordinary questions, no outdated copy is offered.
export function pruneReviewDrafts(snapshot: Snapshot) {
  const { projects } = snapshot
  pruneSavedFeedback((project, issue) => {
    const p = unique(projects, project)
    const i = p && unique(p.issues, issue)
    return p && i ? reviewContext(p, i, snapshot).scope : ''
  })
  for (const [scope, entry] of drafts) {
    const p = unique(projects, entry.project)
    const i = p && unique(p.issues, entry.issue)
    if (!p || !i || reviewContext(p, i, snapshot).scope !== scope) {
      forget(scope)
      notify(scope, i?.closed ? resolved : { text: '' })
    } else if (entry.expires <= Date.now()) forget(scope)
  }
}

function sameAcceptance(p: Project, i: Issue, receipt?: Issue) {
  const attempt = unique(p.tasks, i.task)?.attempts?.at(-1)
  return (
    !!receipt &&
    receipt.id === i.id &&
    receipt.at === i.at &&
    receipt.worker === i.worker &&
    receipt.task === i.task &&
    receipt.turn === i.turn &&
    receipt.result === i.result &&
    receipt.acceptance?.finalCheck === i.checkRuns?.at(-1)?.id &&
    !!attempt?.id &&
    attempt.worker === i.worker &&
    attempt.status === 'completed' &&
    receipt.acceptance?.attempt === attempt.id
  )
}

export function useReviewDraft(scope: string, i: Issue, accepted: React.RefObject<Issue | undefined>) {
  const { p, run, close, foreground, retire } = usePanel()
  const checked = finalCheck(p, i, unique(p.tasks, i.task)?.attempts?.at(-1))
  const checking = i.checkRuns?.at(-1)?.status === 'running'
  const checkRequired = (!!i.checkRuns?.length || !!unique(p.tasks, i.task)?.ciRepair) && !checked
  const request = JSON.stringify([p.id, !!p.demo, i.id])
  const [draft, setDraft] = useState<Draft>(() => {
    const entry = drafts.get(scope)
    return entry && entry.expires > Date.now() ? entry.draft : { text: '' }
  })
  const [pendingScope, setPendingScope] = useState(() => pending.get(request))
  const current = useRef(draft)
  const visible = useRef(false)
  const edited = useRef(false)

  function show(next: Draft) {
    // Keep a changed review distinct from settlement of the submitted one.
    if (next !== resolved) edited.current = true
    current.current = next
    setDraft(next)
  }

  useLayoutEffect(() => {
    visible.current = foreground !== false
    const receive = (key: string, next?: Draft) => {
      if (key === scope && next) show(next)
      setPendingScope(pending.get(request))
    }
    receive(scope)
    listeners.add(receive)
    return () => {
      visible.current = false
      listeners.delete(receive)
    }
  }, [scope, request, foreground])

  const recovery = useFeedbackRecovery(
    scope,
    !draft.text && pendingScope === undefined,
    // A field cleared after typing is a new edit even when it looks empty.
    () =>
      visible.current &&
      current.current === draft &&
      !draft.text &&
      !pending.has(request) &&
      !drafts.has(scope),
    (text, expires) => {
      const next = { text }
      keep(scope, p.id, i.id, next, expires)
      notify(scope, next)
    },
  )

  // Release the window lock and keep the committed copy on disk. An
  // explicit clear in the editor still removes the selected draft.
  function chooseAnother() {
    if (pending.has(request) || current.current !== draft || drafts.get(scope)?.draft !== draft) return
    if (!recovery.leave?.()) return
    forget(scope, false)
    notify(scope, { text: '' })
  }

  function edit(text: string) {
    if (pending.get(request) === scope) return
    const next = { text }
    if (!scope) return show(next)
    forget(scope, false)
    if (unsafeFeedback(text)) {
      clearFeedback(scope)
      notify(scope, { text: '' })
      return show(next)
    }
    if (text) saveFeedback(scope, p.id, i.id, text, keep(scope, p.id, i.id, next))
    else clearFeedback(scope)
    notify(scope, next)
  }

  async function submit(choice: 'revise' | 'accept') {
    const revise = choice === 'revise'
    if (checking || (!revise && checkRequired)) return
    if (pending.has(request) || current.current !== draft || (revise && !draft.text.trim())) return
    edited.current = false
    pending.set(request, scope)
    notify(scope)
    try {
      const data = revise
        ? { id: i.id, revise: true, answer: draft.text }
        : {
            id: i.id,
            answer: 'Accept result',
            reviewChanges: i.reviewChanges,
            ...(checked && { finalCheck: checked.id }),
          }
      if (!(await run('resolve', data))) return
      // A receipt can arrive after a search jump or after another edit
      // (even to identical text). Retire only the submitted revision.
      const settled = current.current === resolved
      const unchanged = !edited.current
      if (drafts.get(scope)?.draft === draft) {
        forget(scope)
        notify(scope, resolved)
      } else if (current.current === draft) show(resolved)
      if (visible.current && unchanged) close()
      // Empty feedback has no cached draft for pruning to mark resolved.
      // Match its acceptance on the original foreground frame instead.
      else if (unchanged && (revise ? settled : sameAcceptance(p, i, accepted.current))) retire?.()
    } finally {
      if (pending.delete(request)) notify(scope)
    }
  }

  return {
    text: draft.text,
    edit,
    submit,
    sending: pendingScope !== undefined,
    readOnly: pendingScope === scope,
    checking,
    checkRequired,
    recovery,
    chooseAnother,
    localOnly: !scope || unsafeFeedback(draft.text),
  }
}
