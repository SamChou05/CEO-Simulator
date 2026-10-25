import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, NotebookPen } from 'lucide-react'
import { validResultBrief } from '../../server/result-brief.mjs'
import { validResultFilter } from '../../server/result-filter.mjs'
import { validDeferredSelection } from '../../server/deferred-messages.mjs'
import { moveSourceAttempt } from '../../server/move-source.mjs'
import { formatMoveNote, pendingMoveNote } from '../../server/move-note.mjs'
import { pendingResultFilter, reviewedMessages } from '../pendingMessages'
import { agentLabel } from '../agentLabel'
import { unique } from '../records'
import { agentName } from './moveEndpoint'
import { kinds } from './format'
import { MoveReplies, useMoveReplies } from './MoveReplies'
import { PriorMoveNote } from './PriorMoveNote'
import { MoveBriefHold } from './MoveBriefHold'
import { useMoveOutcomes } from './MoveOutcomes'
import type { Message, MoveNote, Project, Task, Worker } from '../types'
import { usePanel } from './context'
import { useMoveEvidence } from './MoveEvidence'
import type { QueueFilter } from './MoveDeferred'
import type { ReportPicker } from './MoveReports'
import './continuation-note.css'

const fields = [
  ['completed', 'Completed work', 'What has already been done?'],
  ['remaining', 'Remaining work', 'What should the next agent do?'],
  ['caution', 'Cautions', 'What might have changed or need checking?'],
] as const
const empty = { completed: '', remaining: '', caution: '', copied: [] as string[] }
const limit = 2000
type Note = Omit<MoveNote, 'worker'>

export function ResumeSharing({ task }: { task: Task }) {
  const { p } = usePanel()
  if (
    task.moveNote ||
    task.resultFilter ||
    task.resultBrief !== undefined ||
    !['failed', 'interrupted'].includes(task.status)
  )
    return null
  const last = task.attempts?.at(-1)
  const move =
    last?.worker === task.worker && last.moveNote?.worker === task.worker ? last.moveNote : undefined
  const omitted = move?.omitResults
  const results = Array.isArray(omitted) && omitted.some((id) => task.deps.includes(id))
  const skipped =
    move?.skipDeferred === true ||
    !!move?.onlyDeferred?.length ||
    (last?.worker === task.worker &&
      last.resultFilter?.worker === task.worker &&
      validResultFilter(task, last.resultFilter))
  const consumed =
    move?.holdForBrief === true || (last?.worker === task.worker && validResultBrief(task, last.resultBrief))
  const owner = move && unique(p.workers, task.worker)
  if (!results && !skipped && !consumed && !owner) return null
  return (
    <>
      {owner && !owner.archived && (
        <PriorMoveNote task={task} to={owner} name={agentLabel(p.workers, owner) ?? owner.name} />
      )}
      {(results || skipped || consumed) && (
        <p className="rd-warn" style={{ flexBasis: '100%' }}>
          {results && 'Resume includes prerequisite excerpts omitted on the previous attempt. '}
          {skipped &&
            'Resume can receive queued messages. The delivery choice applied only to the previous attempt. '}
          {consumed &&
            'Resume won’t pause for guidance changes. The check applied only to the first submission. '}
          Check Run history before retrying.
        </p>
      )}
    </>
  )
}

const delivery = {
  eligible: 'Eligible now',
  received: 'Already received',
  acted: 'Already acted on',
  dismissed: 'Dismissed',
  withdrawn: 'Withdrawn',
  held: 'On hold',
  unknown: 'Receipt unavailable',
}

function sender(p: Project, message: Message) {
  if (!message.from) return 'You'
  const worker = unique(p.workers, message.from)
  if (!worker) return 'Unknown agent'
  const name = agentName(p, worker)
  if (message.createdByUser) return 'You for ' + name
  return name === 'You' ? 'Agent You' : name
}

function SelectedMessages({ task, links }: { task: Task; links: boolean }) {
  const { p, open } = usePanel()
  const rows = reviewedMessages(p, task)
  if (!rows?.length) return <p className="rd-warn">Queued message selection unverified.</p>
  return (
    <ol className="rd-selected-messages rd-stack rd-tight" aria-live="polite">
      {rows.map(({ id, message, status }, index) => {
        if (!message || status === 'unknown') return <li key={id}>{delivery.unknown}</li>
        const label = (kinds[message.kind] || 'Message') + ' from ' + sender(p, message)
        return (
          <li key={id}>
            <bdi>{label}</bdi> · <strong>{delivery[status]}</strong>
            {links && (
              <button
                type="button"
                className="rd-link"
                aria-label={`Open receipt ${index + 1} · ${label} · ${delivery[status]}`}
                onClick={() => open({ kind: 'message', id })}
              >
                Open receipt
              </button>
            )}
          </li>
        )
      })}
    </ol>
  )
}

function PendingResultFilter({ task, links }: { task: Task; links: boolean }) {
  const { p } = usePanel()
  const filter = pendingResultFilter(p, task)
  if (!filter)
    return <p className="rd-warn">Queued message selection unverified. Check the receiving assignment.</p>
  return (
    <section className="rd-box rd-outline rd-continuation-preview" aria-label="Handoff message limit">
      <strong>Handoff message limit</strong>
      {filter.skipDeferred ? (
        <p>No queued messages will attach to the first attempt.</p>
      ) : (
        <details>
          <summary>Messages eligible at handoff ({filter.onlyDeferred?.length})</summary>
          <SelectedMessages task={task} links={links} />
        </details>
      )}
      <p className="rd-muted">
        Another assignment may receive a message first. Later turns, including automatic replies, can receive
        new arrivals. This limit applies once. The agent can still see its thread history.
      </p>
    </section>
  )
}

export function PendingContinuationNote({
  task,
  deps = task.deps,
  moving,
  reviewGuidance,
}: {
  task: Task
  deps?: string[]
  moving?: boolean
  reviewGuidance?: boolean
}) {
  const { p } = usePanel()
  const raw = task.moveNote
  const pending = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    if (moving) pending.current?.scrollIntoView({ block: 'start' })
  }, [moving])
  if (p.demo) return null
  if (task.resultBrief !== undefined || task.resultFilter) {
    const recipient = unique(p.workers, task.worker)
    const interactive = !!reviewGuidance && !moving
    return (
      <>
        {task.resultBrief !== undefined && (
          <section
            ref={pending}
            className="rd-box rd-outline rd-continuation-preview"
            aria-label="Destination guidance"
          >
            <strong>Destination guidance</strong>
            {recipient ? (
              <MoveBriefHold task={task} owner={recipient} interactive={interactive} />
            ) : (
              <p className="rd-warn">The recipient could not be verified.</p>
            )}
            <p className="rd-muted">First submission only. Cancelling this task removes the check.</p>
          </section>
        )}
        {task.resultFilter && <PendingResultFilter task={task} links={interactive} />}
      </>
    )
  }
  if (!raw) return null
  const owner = raw.worker === task.worker && unique(p.workers, task.worker)
  const recipient = owner && agentLabel(p.workers, owner)
  const note = pendingMoveNote({ moveNote: raw, deps })
  const removed = raw.omitResults?.filter((id) => !deps.includes(id))
  const skip = note?.skipDeferred === true
  const guarded = raw.holdForBrief === true
  const selected = raw.onlyDeferred
  const options = skip || guarded || selected !== undefined
  const invalid = selected !== undefined && (skip || !validDeferredSelection(selected))
  const heading = options ? 'Pending reassignment options' : 'Pending continuation note'
  const hasContent = note && (note.completed || note.remaining || note.caution || note.evidence?.length)
  return (
    <section ref={pending} className="rd-box rd-outline rd-continuation-preview" aria-label={heading}>
      <strong>{heading}</strong>
      {moving && (
        <p className="rd-warn">
          {options
            ? 'Saving this change will remove these options.'
            : 'Saving this change will remove this note.'}
          {owner && (
            <>
              {' '}
              Shown for <bdi>{recipient}</bdi> only.
            </>
          )}
        </p>
      )}
      {guarded &&
        owner &&
        (reviewGuidance ? (
          <MoveBriefHold task={task} owner={owner} />
        ) : (
          <p>
            The next attempt for <bdi>{recipient}</bdi> pauses if shared guidance changes.
          </p>
        ))}
      {invalid && <p className="rd-warn">Queued message selection unverified.</p>}
      {!invalid && skip && owner && (
        <p>
          This task’s next attempt will leave queued messages for later, including any that arrive before it
          starts. Another eligible task or resume for <bdi>{recipient}</bdi> can receive them.
        </p>
      )}
      {!invalid && selected && owner && (
        <details>
          <summary>
            Only selected queued messages ({selected.length}) for <bdi>{recipient}</bdi>
          </summary>
          <p>
            These messages were eligible when selected. Only those still eligible at the next attempt can be
            included. They aren’t reserved and another task may receive them first. Earlier conversation
            history stays visible.
          </p>
          <SelectedMessages task={task} links={!!reviewGuidance && !moving} />
        </details>
      )}
      {!!hasContent && (
        <div className="rd-copy" tabIndex={0}>
          {formatMoveNote(note)}
        </div>
      )}
      {!!note?.omitResults?.length && (
        <p className="rd-wrap">
          Prerequisite excerpts omitted on the next attempt ({note.omitResults.length}) ·{' '}
          <bdi>{note.omitResults.join(', ')}</bdi>
        </p>
      )}
      {!!removed?.length && (
        <p className="rd-wrap">
          Still excluded if restored before this attempt · <bdi>{removed.join(', ')}</bdi>
        </p>
      )}
      {owner ? (
        <p className="rd-muted">
          {options ? (
            'These options won’t follow a new owner.'
          ) : (
            <>
              For <bdi>{recipient}</bdi>’s next attempt only. It won’t follow a new owner. See Run history for
              previously submitted notes.
            </>
          )}
        </p>
      ) : (
        <p className="rd-warn">The recipient could not be verified.</p>
      )}
    </section>
  )
}

function Preview({ note, disabled, remove }: { note: Note; disabled: boolean; remove: () => void }) {
  return (
    <section className="rd-box rd-outline rd-continuation-preview" aria-label="Continuation note preview">
      <div className="rd-inline rd-wrap rd-space">
        <strong>Note preview</strong>
        <button type="button" className="rd-link" disabled={disabled} onClick={remove}>
          Remove note
        </button>
      </div>
      <div className="rd-copy" tabIndex={0}>
        {formatMoveNote(note)}
      </div>
    </section>
  )
}

// An owner edit can attach selected history but never carries text written
// for an earlier recipient. The task still requires an explicit Resume.
export function useEditContinuation(task: Task | undefined, to: Worker | undefined) {
  const { p, busy } = usePanel()
  const attempt = task?.assignmentVersion && to?.missionVersion ? moveSourceAttempt(p, task) : undefined
  const evidence = useMoveEvidence(task, attempt, to, busy, 'editTask')
  const outcomes = useMoveOutcomes(task, to, 'editTask', evidence)
  const note = attempt && evidence.selected.length ? { attempt, evidence: evidence.selected } : undefined
  return {
    blocked: evidence.stale || outcomes.blocked,
    fields: {
      ...outcomes.fields,
      ...(note &&
        task && {
          moveNote: note,
          expectedWorker: task.worker,
          expectedStatus: task.status,
          expectedTurnId: null,
        }),
    },
    panel: (
      <>
        {evidence.picker}
        {note && <Preview note={note} disabled={busy} remove={evidence.clear} />}
        {outcomes.panel}
      </>
    ),
  }
}

// Pending omissions are request-only. Stored notes use omitResults.
type ReassignNote = Note & ReportPicker['fields']

type Props = {
  task: Task
  to?: Worker
  commitCleared?: boolean
  attempt?: string
  queueFilter?: QueueFilter
  results?: ReportPicker
  disabled: boolean
  submit: (note?: ReassignNote, fields?: { reviewedOutcomes: string }) => void
}

// The parent keys this action to the reviewed assignment, destination and
// attempt. The draft never enters task templates or other assignment forms.
export function ReassignAction({
  task,
  to,
  attempt,
  commitCleared,
  disabled,
  submit,
  results,
  queueFilter,
}: Props) {
  const { p, snapshot } = usePanel()
  const recipient = useMemo(() => agentLabel(p.workers, to), [p.workers, to])
  const recipientId = useId()
  const warningId = useId()
  const evidence = useMoveEvidence(task, attempt, to, disabled, 'reassign')
  const outcomes = useMoveOutcomes(task, to, 'reassign', evidence)
  const replies = useMoveReplies(task, to)
  const [draft, setDraft] = useState(empty)
  const [reviewed, setReviewed] = useState<string>()
  const remaining = useRef<HTMLTextAreaElement>(null)
  // Native Undo can restore inserted text after a temporary empty value.
  // Keep its receipt markers for the editor lifetime. Explicitly removing
  // the note also replaces the input and its undo stack.
  const [editor, resetEditor] = useState(0)
  const copying = draft.copied.length > 0 && !!draft.remaining.trim()
  const unavailable =
    copying && (p.activityStale || !!p.storageHold || !snapshot || unique(snapshot.projects, p.id) !== p)
  const [saved, setSaved] = useState<typeof empty>()
  // An invalidated destination unmounts the editor and resets both reviews.
  // The draft and local copy markers stay scoped to this recipient.
  if (!to && draft !== empty) {
    if (fields.some(([key]) => draft[key].trim())) setSaved(draft)
    setDraft(empty)
  }
  const details = useRef<HTMLDetailsElement>(null)
  const note: Note | undefined = attempt ? { attempt } : undefined
  if (note) {
    if (evidence.selected.length) note.evidence = evidence.selected
    for (const [key] of fields) {
      const text = draft[key].trim()
      if (text) note[key] = text
    }
  }
  const hasText = !!(note?.completed || note?.remaining || note?.caution)
  const included = hasText || note?.evidence ? note : undefined
  // Inserted answers become editable developer text. A receipt change
  // must invalidate a review, never replace or silently erase the draft.
  const keys = useMemo(
    () => (copying ? new Set(replies.map((reply) => reply.key)) : undefined),
    [copying, replies],
  )
  const missing = draft.copied.map((key) => !keys?.has(key))
  const review =
    copying && !unavailable && included && to
      ? JSON.stringify([to.id, to.missionVersion, missing, formatMoveNote(included)])
      : undefined
  if (reviewed && reviewed !== review) setReviewed(undefined)
  const needsReview = copying && (!review || reviewed !== review)
  const omissions = results?.omitted.length ? results : undefined
  const selection: ReassignNote | undefined =
    attempt && (omissions || queueFilter)
      ? {
          ...included,
          attempt,
          ...omissions?.fields,
          ...(queueFilter === 'skip' && { skipDeferred: true }),
          ...(Array.isArray(queueFilter) && { onlyDeferred: queueFilter }),
        }
      : included
  const blocked = !!omissions && (!attempt || omissions.stale || omissions.disabled)
  function append(value: string, key: string) {
    setDraft({ ...draft, remaining: value, copied: [...new Set([...draft.copied, key])] })
    if (details.current) details.current.open = true
    remaining.current?.focus()
  }
  function remove() {
    resetEditor((value) => value + 1)
    setDraft(empty)
    evidence.clear()
    if (!details.current) return
    details.current.open = false
    details.current.querySelector('summary')?.focus()
  }
  return (
    <>
      {to && (
        <MoveReplies
          replies={replies}
          to={to}
          copy={
            attempt && !saved
              ? { remaining: draft.remaining, copied: draft.copied, limit, disabled, append }
              : undefined
          }
        />
      )}
      {to && recipient && <PriorMoveNote task={task} to={to} name={recipient} />}
      {saved && !to && (
        <p role="status">Choose the same agent to review your draft. Choosing another clears it.</p>
      )}
      {saved && to && !attempt && (
        <p role="status">Agent details unavailable. Refresh before reviewing your draft.</p>
      )}
      {attempt && saved && to && (
        <section className="rd-box rd-outline rd-continuation-preview" aria-label="Saved draft">
          <strong>
            Review draft for <bdi>{recipient}</bdi> · <bdi>{to.role}</bdi>
          </strong>
          <p>The agent’s profile changed. Only the text was kept. Select any history again.</p>
          <div className="rd-copy" tabIndex={0}>
            {formatMoveNote(saved)}
          </div>
          <div className="rd-inline rd-wrap">
            <button
              type="button"
              className="rd-btn rd-mini"
              disabled={disabled}
              onClick={() => {
                setDraft(saved)
                setSaved(undefined)
                if (details.current) {
                  details.current.open = true
                  details.current.querySelector('summary')?.focus()
                }
              }}
            >
              {fields.some(([key]) => draft[key]) ? 'Replace edits with draft' : 'Restore draft'}
            </button>
            <button type="button" className="rd-link" disabled={disabled} onClick={() => setSaved(undefined)}>
              Discard draft
            </button>
          </div>
        </section>
      )}
      {attempt && (
        <details
          className="rd-deps rd-continuation"
          ref={details}
          onToggle={(event) => {
            if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: 'nearest' })
          }}
        >
          <summary>
            <NotebookPen size={14} aria-hidden />
            {included ? 'Edit continuation note' : 'Add continuation note'}
            <ChevronRight size={14} aria-hidden />
          </summary>
          <div className="rd-stack">
            <p className="rd-muted">
              Optional. The new agent receives this note on its first attempt. Private chat and permissions
              stay with the original thread.
            </p>
            {fields.map(([key, label, placeholder]) => (
              <label className="rd-field" key={key}>
                <span className="rd-inline rd-space">
                  {label}
                  <span className="rd-muted" aria-hidden>
                    {draft[key].length}/{limit}
                  </span>
                </span>
                <textarea
                  key={editor}
                  ref={key === 'remaining' ? remaining : undefined}
                  aria-label={label}
                  aria-describedby={hasText ? warningId : undefined}
                  rows={2}
                  maxLength={limit}
                  placeholder={placeholder}
                  value={draft[key]}
                  disabled={disabled}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </label>
            ))}
          </div>
        </details>
      )}
      {hasText && (
        <p id={warningId} className="rd-muted" role="status">
          Switching agents will clear the text you entered.
        </p>
      )}
      {evidence.picker}
      {included && <Preview note={included} disabled={disabled} remove={remove} />}
      {copying &&
        to &&
        (unavailable ? (
          <p role="alert">Wait for a fresh project snapshot to review the note.</p>
        ) : (
          <div className="rd-stack rd-tight">
            {missing.includes(true) && (
              <p className="rd-warn" role="alert">
                An inserted answer can no longer be verified. Check the draft before sharing it as your own
                note.
              </p>
            )}
            <label className="rd-check">
              <input
                type="checkbox"
                disabled={disabled}
                key={missing.join()}
                checked={!needsReview}
                onChange={(event) => setReviewed(event.target.checked ? review : undefined)}
              />
              <span>
                I reviewed the continuation note for <bdi>{recipient}</bdi>.
              </span>
            </label>
          </div>
        ))}
      {omissions && to && (
        <div className="rd-stack rd-tight" role="status">
          {omissions.stale ? (
            <p className="rd-warn">
              The move or its prerequisites changed. Reset result sharing and review the excerpts again.
            </p>
          ) : (
            <p className="rd-wrap">
              First attempt only · Omit prerequisite excerpts from <bdi>{omissions.omitted.join(', ')}</bdi>.
              Prerequisites and code checks still apply.
            </p>
          )}
          <button
            type="button"
            className="rd-link"
            disabled={omissions.disabled}
            onClick={() => omissions.change([])}
          >
            Include all results
          </button>
        </div>
      )}
      {outcomes.panel}
      {included && to && (
        <p className="rd-muted" id={recipientId}>
          Note for <bdi className="rd-name">{recipient}</bdi>
        </p>
      )}
      <button
        type="button"
        className="rd-primary"
        aria-describedby={included && to ? recipientId : undefined}
        disabled={
          disabled || needsReview || commitCleared || !!saved || evidence.stale || outcomes.blocked || blocked
        }
        onClick={() => {
          if (blocked || needsReview) return
          submit(selection, outcomes.fields)
        }}
      >
        Reassign task
      </button>
    </>
  )
}
