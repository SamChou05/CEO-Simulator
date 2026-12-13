import { useMemo } from 'react'
import { ChevronRight, History } from 'lucide-react'
import { attemptAccount, resumeMatches } from '../../server/accounts/routing.mjs'
import { identifier, ownedAttempt, timestamp } from '../../server/attempt-evidence.mjs'
import { formatMoveNote } from '../../server/move-note.mjs'
import { attemptReceipts } from '../deferredAttachments'
import { unique } from '../records'
import { turnAccounts } from '../TurnSettings'
import type { MoveNote, Project, Snapshot, Task, Worker } from '../types'
import { turnAccount } from '../work/threadAccount'
import { usePanel } from './context'

// Delivery choices alone are not a note. Only render the recorded fields
// used by the assignment formatter, never a reconstruction from chat.
function readable(note: MoveNote) {
  const fields = [note.completed, note.remaining, note.caution].filter((v) => v !== undefined)
  return (
    (fields.length || note.evidence?.length) &&
    fields.every((v) => typeof v === 'string' && v.trim() && v.length <= 2000 && !v.includes('\0')) &&
    (note.evidence === undefined ||
      (Array.isArray(note.evidence) &&
        note.evidence.every((row) => typeof row?.summary === 'string' && row.summary.trim()))) &&
    (note.omitResults === undefined ||
      (Array.isArray(note.omitResults) && note.omitResults.every(identifier)))
  )
}

function earlierNote(p: Project, task: Task, to: Worker, snapshot?: Snapshot) {
  if (
    p.demo ||
    p.activityStale ||
    p.storageHold ||
    !snapshot ||
    task.planOnly ||
    !task.assignmentVersion ||
    !to.missionVersion ||
    !identifier(to.codex) ||
    !Array.isArray(task.attempts)
  )
    return
  // Look for the most recent acknowledged note to this worker, even if a
  // later attempt failed before starting. Resolve identity by Relay ID.
  // A retry reminder describes only the run being resumed.
  const last = task.attempts.length - 1
  const retry = task.worker === to.id
  const start = retry ? Math.max(0, last) : 0
  for (let i = last; i >= start; --i) {
    // Unbatched dispatches can also carry an explicit recovery binding.
    const a = task.attempts[i]
    const note = a.moveNote
    if (a.worker !== to.id || (!retry && !a.turn) || !note || note.worker !== to.id || !readable(note))
      continue
    const accounts = turnAccounts(snapshot)
    const { profile, provider } = turnAccount(to, accounts)
    if (
      provider !== 'codex' ||
      !profile ||
      profile.accountChanged ||
      profile.loginReview ||
      unique(snapshot.projects, p.id) !== p ||
      snapshot.projects.some((project) => project.workers.some((w) => w !== to && w.codex === to.codex)) ||
      !resumeMatches(to, a) ||
      (a.recovery !== undefined && (a.recovery?.task !== task.id || !a.recovery.thread)) ||
      a.planning ||
      !timestamp(a.startedAt) ||
      !a.endedAt ||
      !timestamp(a.endedAt) ||
      a.endedAt < a.startedAt ||
      !['failed', 'interrupted', 'completed'].includes(a.status)
    )
      return
    const receipts = attemptReceipts(p)
    const { source, valid } = receipts.moveInfo(a, task.id)
    const sender = source && receipts.worker(source.worker)
    if (
      !valid ||
      !source ||
      !sender ||
      !receipts.worker(task.worker) ||
      !identifier(source.id) ||
      !identifier(source.worker) ||
      !attemptAccount(source, sender)
    )
      return
    // The dispatch reservation consumes the note even if the start reply
    // never arrives. A missing turn can support a retry warning only.
    if (a.turn === undefined) {
      const original = turnAccount(sender, accounts).profile
      if (
        !identifier(task.id) ||
        !identifier(a.id) ||
        task.moveNote !== undefined ||
        task.proposal ||
        a.status !== task.status ||
        a.cwd !== (to.cwd || p.cwd) ||
        !attemptAccount(a, to) ||
        (a.recovery && a.recovery.version !== task.assignmentVersion) ||
        p.workers.some((w) => w.run?.task === task.id || w.run?.key === a.id) ||
        !original ||
        original.accountChanged ||
        original.loginReview ||
        !resumeMatches(sender, source) ||
        source.planning ||
        (source.recovery && source.recovery.task !== task.id) ||
        task.attempts
          .slice(task.attempts.indexOf(source) + 1, i)
          .some((run) => run.worker !== to.id || run.turn || run.moveNote)
      )
        return
      return { number: i + 1, unconfirmed: true }
    }
    const match = ownedAttempt(p, { task: task.id, worker: to.id, attempt: a.id, turn: a.turn })
    if (match?.task !== task || match.worker !== to || match.attempt !== a) return
    const text = formatMoveNote(note)
    return { number: i + 1, text, key: JSON.stringify([i, a.id, a.turn, to.codex, note.attempt, text]) }
  }
}

export function PriorMoveNote({ task, to, name }: { task: Task; to: Worker; name: string }) {
  const { p, snapshot } = usePanel()
  const prior = useMemo(() => earlierNote(p, task, to, snapshot), [p, task, to, snapshot])
  if (!prior) return null
  if (prior.unconfirmed)
    return (
      <p className="rd-warn" role="status" style={{ flexBasis: '100%' }}>
        The continuation note from Run {prior.number} may have reached the agent. Resume could repeat work and
        won’t resend the note. Inspect Run history and the checkout first.
      </p>
    )
  const retry = task.worker === to.id
  return (
    <details
      key={prior.key}
      className="rd-deps rd-continuation rd-continuation-preview"
      style={{ flexBasis: '100%', minWidth: 0 }}
    >
      <summary>
        <History size={14} aria-hidden />
        <span>
          {retry ? (
            <>Resume won’t resend the note from Run {prior.number}</>
          ) : (
            <>
              Earlier note received by <bdi>{name}</bdi> · Run {prior.number}
            </>
          )}
        </span>
        <ChevronRight size={14} aria-hidden />
      </summary>
      <div className="rd-stack rd-tight">
        <p className="rd-muted">
          <bdi>{name}</bdi> received this note on Run {prior.number}. {!retry && 'Relay won’t resend it. '}
          The model may no longer have it in context.
        </p>
        <div className="rd-copy" tabIndex={0}>
          {prior.text}
        </div>
      </div>
    </details>
  )
}
