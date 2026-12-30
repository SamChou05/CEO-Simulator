import { CheckCircle2, ChevronRight, FileDiff, History, NotebookPen, TriangleAlert } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { accountId, attemptAccount } from '../server/accounts/routing.mjs'
import { validResultBrief } from '../server/result-brief.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { humanMessage } from '../server/message-source.mjs'
import { sameGuidance } from '../server/move-brief-gate.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { attemptReceipts, type MoveInfo } from './deferredAttachments'
import { omittedMessages } from './pendingMessages'
import { unique } from './records'
import { agentLabels } from './agentLabel'
import { attemptCheck } from './checks/attemptCheck'
import { decisionById, textAt } from './details/decisionHistory'
import { BriefReceipt, BriefVersion, validReceipt } from './details/BriefReceipt'
import { compareBrief, MoveBriefAudit } from './details/MoveBriefAudit'
import { InputReports } from './details/InputReports'
import { AttemptMeter } from './details/AttemptMeter'
import { attemptReplies } from './details/attemptReplies'
import { AttemptCommands } from './details/AttemptCommands'
import type { Attempt, DetailProps, Message, Project, Revision, Worker } from './types'

const short = (hash: string) => hash.slice(0, 8)
const when = (at: number) =>
  new Date(at).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  })

function change(a: Attempt) {
  if (a.reason) return a.reason
  if (a.noCheckout) return 'No checkout'
  if (a.before?.error || a.after?.error) return 'Git state unavailable'
  if (a.before?.dirty || a.after?.dirty) return 'Uncommitted changes'
  if (!a.endedAt) return 'In progress'
  const from = a.before?.revision,
    to = a.after?.revision
  if (!from || !to) return 'Missing revision'
  return from === to ? 'Same commit' : short(from) + ' → ' + short(to)
}

function GitState({ title, value }: { title: string; value?: Revision }) {
  if (!value) return null
  return (
    <div className="rd-revision">
      <span className="rd-muted">{title}</span>
      <div>
        {value.error || (
          <>
            <span>
              {value.branch || 'Detached HEAD'}
              {value.dirty === undefined ? '' : value.dirty ? ' · Uncommitted changes' : ' · Clean'}
            </span>
            {value.revision && <code>{value.revision}</code>}
          </>
        )}
      </div>
    </div>
  )
}

type Props = Pick<DetailProps, 'p' | 'open'> & {
  attempts?: Attempt[]
  commandTask?: string
  linkedStart?: string
  moving?: boolean
}

// The task's dependencies and their reports may have changed since dispatch.
// Only the receiving attempt records which excerpts were omitted.
function omittedIds(ids?: string[]) {
  if (!Array.isArray(ids) || !ids.length) return
  const seen = new Set<string>()
  for (const id of ids) {
    if (!identifier(id) || seen.has(id)) return
    seen.add(id)
  }
  return ids
}

function queueReceipt(attempt: Attempt) {
  const selected = attempt.resultFilter?.onlyDeferred ?? attempt.moveNote?.onlyDeferred
  const count = attempt.skippedDeferred
  if (selected || attempt.resultFilter) {
    const included = attempt.deferred?.length ?? 0
    return `${selected?.length ?? 0} selected · ${included} included at dispatch · ${count} left for later`
  }
  return count + (count === 1 ? ' message' : ' messages') + ' left for later at dispatch'
}

const currentDelivery = {
  received: 'Received on another task',
  acted: 'Acted on',
  eligible: 'Queued',
  held: 'On hold',
  withdrawn: 'Withdrawn',
  dismissed: 'Dismissed',
  unknown: 'Receipt unavailable',
}

function MoveReceipt({
  p,
  open,
  attempt,
  move,
  ownerName,
}: Pick<Props, 'p' | 'open'> & { attempt: Attempt; move: MoveInfo; ownerName: (id: string) => string }) {
  const note = attempt.moveNote
  if (!note) return null
  const { source, queue, valid } = move
  const owner = source && unique(p.workers, source.worker)
  const guarded = note.holdForBrief === true
  const localChoice = guarded || queue
  const destination = note.worker && note.worker === attempt.worker
  const confirmed =
    destination &&
    valid &&
    typeof attempt.turn === 'string' &&
    attempt.turn.trim() &&
    (!localChoice || (!!source && identifier(attempt.turn)))
  const audit =
    note.atMove !== undefined &&
    confirmed &&
    source &&
    owner &&
    unique(p.workers, attempt.worker) &&
    [source.id, source.worker, attempt.id, attempt.worker, attempt.turn].every(identifier)
      ? compareBrief(note.atMove, attempt.brief)
      : undefined
  // Current project text cannot establish that a guarded handoff matched.
  // Check both the original approval and the recorded dispatch versions.
  const reviewed = note.confirmedBrief ?? note.atMove
  const matched =
    guarded &&
    audit &&
    note.previewMatched === true &&
    validReceipt(reviewed) &&
    sameGuidance(reviewed, attempt.brief)
  const omitted = omittedIds(note.omitResults)
  const fields = [note.completed, note.remaining, note.caution].filter((value) => value !== undefined)
  const optionsOnly =
    localChoice &&
    !fields.some((value) => typeof value === 'string' && value.trim()) &&
    !note.evidence?.length &&
    note.omitResults === undefined
  const readable =
    (fields.length || note.evidence?.length || omitted) &&
    fields.every((value) => typeof value === 'string') &&
    (note.evidence === undefined ||
      (Array.isArray(note.evidence) && note.evidence.every((item) => typeof item?.summary === 'string')))
  return (
    <details className="rd-continuation-preview">
      <summary className="rd-wrap">
        <NotebookPen size={14} aria-hidden />
        {!optionsOnly && (
          <>
            <span>Continuation note</span>
            <span className="rd-muted">{confirmed ? 'Delivery confirmed' : 'Delivery unconfirmed'}</span>
          </>
        )}
        {queue && <span>{valid ? queueReceipt(attempt) : 'Deferred message count unavailable'}</span>}
        {guarded && (
          <span>
            {matched
              ? (note.confirmedBrief ? 'Updated guidance confirmed' : 'Guidance unchanged') +
                ' · Brief v' +
                reviewed.revision
              : 'Guidance check unverified'}
          </span>
        )}
        {optionsOnly && !confirmed && <span className="rd-muted">Turn unconfirmed</span>}
        {audit?.changed && !matched && <span>Shared context changed</span>}
      </summary>
      <div className="rd-box">
        <span className="rd-muted">
          {source ? (
            <>
              Source attempt · <bdi title={source.worker}>{ownerName(source.worker)}</bdi>
              {owner?.archived && ' · Archived'} ·{' '}
              <time dateTime={new Date(source.startedAt).toISOString()}>{when(source.startedAt)}</time>
            </>
          ) : (
            'Source attempt unavailable'
          )}
        </span>
        {!optionsOnly && (
          <p className="rd-copy" tabIndex={0}>
            {!destination
              ? 'The recorded destination does not match this attempt.'
              : readable
                ? formatMoveNote({ ...note, omitResults: omitted })
                : 'Note text unavailable'}
          </p>
        )}
        {destination &&
          note.omitResults !== undefined &&
          (omitted ? (
            <>
              <span className="rd-muted">
                Omitted prerequisite task IDs · Only the count appears in the note.
              </span>
              <div
                role="list"
                aria-label="Omitted prerequisite task IDs"
                tabIndex={0}
                style={{ overflowWrap: 'anywhere', maxHeight: '20dvh', overflow: 'auto' }}
              >
                {omitted.map((id) => (
                  <div key={id} role="listitem">
                    <code dir="auto">{id}</code>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <span className="rd-warn">Omitted prerequisite task IDs unavailable.</span>
          ))}
        {audit ? (
          <MoveBriefAudit p={p} open={open} audit={audit} previewMatched={note.previewMatched} />
        ) : confirmed && source && note.atMove !== undefined ? (
          <span className="rd-muted">Shared context comparison unavailable.</span>
        ) : null}
      </div>
    </details>
  )
}

// A result was reviewed in the destination project before it had any local
// attempt. Compare that receipt only with this submission, never live guidance.
function ResultGuidanceReceipt({
  p,
  attempt,
  commandTask,
  receipts,
}: Pick<Props, 'p' | 'commandTask'> & {
  attempt: Attempt
  receipts: ReturnType<typeof attemptReceipts>
}) {
  const run = receipts.run(attempt.id)
  const owner = receipts.worker(attempt.worker)
  const guard = attempt.resultBrief
  const task = run?.task
  const unavailable = <span className="rd-warn">Destination guidance · Guidance check unverified</span>
  if (
    !task ||
    !guard ||
    !owner ||
    run.attempt !== attempt ||
    (commandTask && task.id !== commandTask) ||
    !identifier(task.id) ||
    !identifier(attempt.id) ||
    !timestamp(attempt.startedAt) ||
    (attempt.accountId ?? 'default') !== (owner.accountId ?? 'default') ||
    task.handoff?.source?.project === p.id ||
    !validResultBrief(task, guard) ||
    guard.worker !== attempt.worker ||
    attempt.moveNote !== undefined ||
    task.resultBrief !== undefined ||
    task.attempts?.some(
      (other, index) =>
        (other !== attempt && other.resultBrief !== undefined) ||
        (index < run.index &&
          (other.turn || other.worker !== attempt.worker || other.moveNote || other.resultFilter)),
    )
  )
    return unavailable
  const reviewed = guard.confirmedBrief ?? guard.atReview
  const audit = compareBrief(guard.atReview, attempt.brief)
  if (!audit || !sameGuidance(reviewed, attempt.brief)) return unavailable
  const status = !identifier(attempt.turn)
    ? 'Turn unconfirmed'
    : guard.confirmedBrief
      ? 'Updated guidance confirmed'
      : 'Guidance unchanged'
  return (
    <details className="rd-continuation-preview">
      <summary className="rd-wrap">
        Destination guidance · {status} · Brief v{audit.after}
      </summary>
      <div className="rd-box rd-stack rd-tight">
        <strong>At handoff · Brief v{audit.before}</strong>
        {audit.before !== audit.after && <BriefVersion p={p} revision={audit.before} />}
        <span>Recent decisions at handoff ({guard.atReview.decisions.length})</span>
        {guard.atReview.decisions.map(({ id, revision }) => (
          <p key={id} className="rd-copy" tabIndex={0}>
            v{revision} ·{' '}
            <bdi>{textAt(decisionById(p.notes, id), revision) || 'Decision text unavailable'}</bdi>
          </p>
        ))}
        <strong>At dispatch · Brief v{audit.after}</strong>
        <span className="rd-muted">
          {audit.reordered
            ? 'Decision order changed. '
            : audit.changes.length
              ? 'Recent decisions changed. '
              : ''}
          See Project brief at dispatch for the submitted guidance. This check applied once.
        </span>
      </div>
    </details>
  )
}

function CompareRun({ attempt: a, open }: { attempt: Attempt; open: DetailProps['open'] }) {
  const source = a.before?.revision
  const target = a.after?.revision === source ? undefined : a.after?.revision
  if (!source) return null
  return (
    <button
      className="rd-link"
      title={
        target
          ? 'Compare committed changes between the recorded revisions. Local edits are excluded.'
          : 'Includes all committed and local changes in this checkout since the starting commit.'
      }
      onClick={() => open({ kind: 'git', worker: a.worker, source, target })}
    >
      <FileDiff size={14} />
      {target ? 'Compare run commits' : 'Compare checkout since this run started'}
    </button>
  )
}
// A pending start can acquire its first native turn without losing focus.
// Keep expanded receipts through a missing acknowledgement. Remember the
// last confirmed turn so an intervening gap cannot mask its replacement.
function RunCard({ attempt, children }: { attempt: Attempt; children: ReactNode }) {
  const { turn } = attempt
  const [run, setRun] = useState({ turn, key: 0 })
  if (turn && turn !== run.turn) setRun({ turn, key: run.key + (run.turn ? 1 : 0) })
  return (
    <article key={run.key} className="rd-stack rd-tight" data-attempt={attempt.id} tabIndex={-1}>
      {children}
    </article>
  )
}

// Only called after lookup has verified this message and receiving attempt.
// Legacy receipts have no historical label. Chat prose cannot supply one.
function attachmentAuthor(p: Project, a: Attempt, message: Message, confirmed: boolean, sender?: Worker) {
  const authors = confirmed ? a.deferredAuthors : undefined
  const saved =
    Array.isArray(authors) && authors.length <= 8 ? authors.filter((row) => row?.message === message.id) : []
  if (!sender || typeof sender.name !== 'string' || !sender.name.trim())
    return { name: humanMessage(message) && !saved.length ? 'You' : 'Unavailable sender' }

  const [author] = saved
  if (
    authors !== undefined &&
    (saved.length !== 1 ||
      author.from !== sender.id ||
      typeof author.name !== 'string' ||
      !author.name.trim())
  )
    return { name: 'Unavailable sender' }

  const previous = author && author.name !== sender.name ? author.name : undefined
  const duplicate = p.workers.some(
    (w) => w !== sender && typeof w.name === 'string' && w.name.toLowerCase() === sender.name.toLowerCase(),
  )
  return {
    name: sender.name + (duplicate || previous ? ' (' + sender.id + ')' : ''),
    previous,
    note: authors === undefined ? 'Current sender name only' : undefined,
  }
}

export function AttemptHistory({ p, open, attempts, commandTask, moving, linkedStart }: Props) {
  const [expanded, setExpanded] = useState(false)
  const details = useRef<HTMLDetailsElement>(null)
  // Task, goal usage and move evidence links focus the exact article before
  // the native toggle fires. Keep that target in view as its siblings fill in.
  useLayoutEffect(() => {
    if (expanded) details.current?.querySelector(':scope > article:focus')?.scrollIntoView({ block: 'start' })
  }, [expanded])
  if (!attempts?.length) return null
  const recent = [...attempts].sort((a, b) => b.startedAt - a.startedAt)
  // The assignment may now belong to someone else. Never fall back to
  // "You" or to a different worker with a reused name.
  const labels = agentLabels(p.workers)
  const owners = new Map<string, Worker | undefined>()
  for (const w of p.workers) owners.set(w.id, owners.has(w.id) ? undefined : w)
  function ownerName(id: string) {
    const owner = owners.get(id)
    return owner?.name ? (labels.get(id) ?? owner.name) : 'Agent unavailable'
  }
  const receipts = attemptReceipts(p)
  const { moveInfo, lookup } = receipts
  const task = commandTask ? unique(p.tasks, commandTask) : undefined
  // Only the full task panel has the same stored sequence as Correspondence.
  const source = !p.demo && task?.attempts === attempts ? task : undefined
  const replies = expanded && source ? attemptReplies(p, source, receipts) : undefined
  const omitted = omittedMessages(p, receipts)
  function omissions(a: Attempt, move: MoveInfo) {
    const rows = omitted(a, move)
    if (!rows?.length) return null
    return (
      <div className="rd-box rd-stack rd-tight">
        <strong>Selected but not included</strong>
        <p className="rd-muted">
          “Left for later” counts other messages queued at dispatch. These statuses are current.
        </p>
        <ol className="rd-selected-messages rd-stack rd-tight">
          {rows.map(({ id, position, state, key }) => (
            <li key={position + ':' + (key ?? id)} value={position}>
              {currentDelivery[state]}
              {key && (
                <button
                  type="button"
                  className="rd-link"
                  aria-label={`Open receipt ${position} · ${currentDelivery[state]}`}
                  onClick={() => open({ kind: 'message', id })}
                >
                  Open receipt
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    )
  }
  function attachments(a: Attempt) {
    if (a.deferred === undefined || a.moveNote?.skipDeferred === true) return null
    if (!Array.isArray(a.deferred)) return <span className="rd-muted">Deferred attachment unverified</span>
    return [...new Set(a.deferred)].map((id, index) => {
      const link = lookup(id)
      if (!link || link.attempt !== a || (commandTask && link.task.id !== commandTask))
        return (
          <span className="rd-muted" key={'missing-' + index}>
            {a.turn ? 'Deferred attachment unverified' : 'Delivery unconfirmed for this run'}
          </span>
        )
      const { message, confirmed } = link
      const sender = message.from ? owners.get(message.from) : undefined
      const { name, previous, note } = attachmentAuthor(p, a, message, confirmed, sender)
      return (
        <button
          key={'message-' + id}
          type="button"
          aria-description={note}
          className="rd-row"
          onClick={() => open({ kind: 'message', id })}
        >
          <span className="rd-fill">
            {confirmed ? 'Attached' : 'Delivery unconfirmed ·'} {message.kind} from{' '}
            {previous && (
              <>
                <bdi>{previous}</bdi> at dispatch · now{' '}
              </>
            )}
            <bdi>{name}</bdi> · {message.text.slice(0, 90)}
            {note && (
              <small className="rd-muted" aria-hidden>
                {' '}
                · {note}
              </small>
            )}
          </span>
          <ChevronRight size={14} />
        </button>
      )
    })
  }
  function checkEvidence(attempt: Attempt) {
    const id = attempt.checkRunId
    if (!id) return null
    // A retry or reassignment can change the task's latest run. Only show
    // the historical record linked to this attempt, in its original scope.
    const matches = p.tasks.filter((t) => t.attempts?.some((a) => a.id === attempt.id))
    const task = matches[0]
    const run = matches.length === 1 && attemptCheck(task, attempt)
    if (!run || !run.endedAt)
      return (
        <span className="rd-muted" title={id}>
          Check record unavailable
        </span>
      )
    return (
      <button
        type="button"
        className="rd-link"
        title={'Open task check history · ' + run.revision + ' · ' + id}
        onClick={() => open({ kind: 'task', id: task.id, tab: 'checks', source: id })}
      >
        <CheckCircle2 size={14} />
        <span>
          Before work · Passed {run.name} · {short(run.revision)} ·{' '}
          <time dateTime={new Date(run.endedAt).toISOString()}>{when(run.endedAt)}</time>
        </span>
        <ChevronRight size={13} />
      </button>
    )
  }
  function contents(a: Attempt) {
    // Retain the small-history disclosures, including their nested open state.
    if (!expanded && recent.length > 20) return null
    const run = source && receipts.run(a.id)
    const number = run && run.task === source && run.attempt === a ? run.index + 1 : undefined
    const move = moveInfo(a, commandTask)
    return (
      <>
        <div className="rd-inline rd-space">
          <span>
            {linkedStart && linkedStart === a.id && <strong>Linked from Activity · </strong>}
            {number && <>Run {number} · </>}
            <span className="rd-name" title={a.worker}>
              {ownerName(a.worker)}
              {owners.get(a.worker)?.archived && ' · Archived'}
            </span>
          </span>
          <span className="rd-pill" data-status={a.status}>
            {a.status}
          </span>
        </div>
        <span className="rd-muted">
          {when(a.startedAt)}
          {a.endedAt && ' – ' + when(a.endedAt)}
        </span>
        {!p.demo && <AttemptMeter attempt={a} run={owners.get(a.worker)?.run} />}
        {a.settings && (
          <span className="rd-muted">
            {a.settings.model || 'Uses thread settings'}
            {a.settings.effort && ' · ' + a.settings.effort + ' reasoning'}
          </span>
        )}
        {!p.demo && a.resultBrief !== undefined && (
          <ResultGuidanceReceipt p={p} attempt={a} commandTask={commandTask} receipts={receipts} />
        )}
        {a.resultFilter !== undefined ? (
          <span className="rd-wrap">
            Destination messages · {move.valid ? queueReceipt(a) : 'Deferred message count unavailable'}
            {move.valid && !identifier(a.turn) && ' · Turn unconfirmed'}
          </span>
        ) : (
          a.moveNote && <MoveReceipt p={p} open={open} attempt={a} move={move} ownerName={ownerName} />
        )}
        {omissions(a, move)}
        {a.goal?.text && (
          <details>
            <summary>Worker goal at dispatch · v{a.goal.revision}</summary>
            <p className="rd-copy">{a.goal.text}</p>
          </details>
        )}
        {a.inputReports !== undefined && (
          <InputReports p={p} open={open} attempt={a} receipts={receipts} commandTask={commandTask} />
        )}
        {replies?.get(a)?.map(({ message, from, receipt, position }) => (
          <button
            key={message.id}
            className="rd-link"
            type="button"
            onClick={() => open({ kind: 'message', id: message.id, ...(moving && { returnToMove: true }) })}
          >
            <ChevronRight size={14} aria-hidden />
            <span className="rd-wrap">
              Reply{position && ' ' + position} · <bdi>{from}</bdi> · {receipt}
            </span>
          </button>
        ))}
        {a.brief && <BriefReceipt p={p} open={open} receipt={a.brief} />}
        {!a.noCheckout && (
          <>
            <code>{a.cwd}</code>
            <GitState title="Before" value={a.before} />
            <GitState title="After" value={a.after} />
            {commandTask && <AttemptCommands task={commandTask} attempt={a} />}
          </>
        )}
        {a.recoveredAt && (
          <p className="rd-muted">
            Original reply recovered {when(a.recoveredAt)}. No final checkout was observed.
          </p>
        )}
        {a.reason && (
          <p>
            {a.recoveredAt ? 'Interruption · ' : ''}
            {a.reason}
          </p>
        )}
        {checkEvidence(a)}
        {move.valid && attachments(a)}
        {(a.concurrent || a.shared) && (
          <p className="rd-muted rd-inline">
            <TriangleAlert size={14} />
            {a.concurrent
              ? 'Other work overlapped in this checkout. The commit cannot serve as proof of a code dependency.'
              : 'Shared checkout. Revisions describe the entire checkout and may include work by others.'}
          </p>
        )}
        {a.decisionRefs?.map((ref) => {
          const note = decisionById(p.notes, ref.id)
          const text = textAt(note, ref.revision)
          return (
            <button
              key={ref.id}
              type="button"
              className="rd-link"
              disabled={!note}
              onClick={() => open({ kind: 'brief', id: ref.id })}
            >
              <CheckCircle2 size={14} />
              <span>
                Decision v{ref.revision} · {text || 'Unavailable'}
              </span>
            </button>
          )
        })}
        {a.moveCommit && (
          <p className="rd-muted">
            Verified reassignment commit on <bdi>{a.moveCommit.branch}</bdi> ·{' '}
            <code className="rd-copy">{a.moveCommit.revision}</code>
          </p>
        )}
        {a.verified?.map((v) => (
          <button
            key={v.task}
            type="button"
            className="rd-link"
            title={v.integratedRevision ? v.revision + ' → ' + v.integratedRevision : v.revision}
            onClick={() => open({ kind: 'task', id: v.task })}
          >
            <CheckCircle2 size={14} />
            <span>
              Verified {short(v.revision)} from {p.tasks.find((t) => t.id === v.task)?.title || v.task}
              {v.integratedRevision && ' in reviewed merge ' + short(v.integratedRevision)}
            </span>
          </button>
        ))}
        {a.turn && <span className="rd-muted">Turn {a.turn}</span>}
        {!p.demo && owners.get(a.worker) && <CompareRun attempt={a} open={open} />}
      </>
    )
  }
  return (
    <details
      ref={details}
      className="rd-deps rd-evidence"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary>
        <History size={16} />
        <span>Run history ({recent.length})</span>
        <span className="rd-muted rd-fill rd-ellipsis" title={change(recent[0])}>
          {change(recent[0])}
        </span>
        <ChevronRight size={15} />
      </summary>
      {recent.map((a) => (
        <RunCard
          key={JSON.stringify([a.id, a.worker, accountId(a), attemptAccount(a, owners.get(a.worker))])}
          attempt={a}
        >
          {contents(a)}
        </RunCard>
      ))}
    </details>
  )
}
