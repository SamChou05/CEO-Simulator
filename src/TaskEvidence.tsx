import { CheckCircle2, ChevronRight, FileDiff, History, NotebookPen, TriangleAlert } from 'lucide-react'
import { matchesDeferredChoice } from '../server/deferred-messages.mjs'
import { identifier, timestamp } from '../server/attempt-evidence.mjs'
import { sameGuidance } from '../server/move-brief-gate.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { deferredAttachments } from './deferredAttachments'
import { unique } from './records'
import { attemptCheck } from './checks/attemptCheck'
import { decisionById, textAt } from './details/decisionHistory'
import { BriefReceipt, validReceipt } from './details/BriefReceipt'
import { compareBrief, MoveBriefAudit } from './details/MoveBriefAudit'
import { AttemptMeter } from './details/AttemptMeter'
import { AttemptCommands } from './details/AttemptCommands'
import type { Attempt, DetailProps, Revision, Worker } from './types'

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

type Props = Pick<DetailProps, 'p' | 'open'> & { attempts?: Attempt[]; commandTask?: string }

function ownsRun(p: Props['p'], attempt: Attempt) {
  const worker = unique(p.workers, attempt.worker)
  if (!worker) return false
  const { accountId = 'default' } = worker
  const { accountId: dispatched = 'default' } = attempt
  return [attempt.id, attempt.worker, accountId].every(identifier) && dispatched === accountId
}

// A review can show only the receiving attempt. Resolve the recorded source
// in that same task, never by the current owner or the nearest timestamp.
function moveSource(p: Props['p'], attempt: Attempt, commandTask?: string) {
  const note = attempt.moveNote
  if (!note?.attempt || !note.worker || note.worker !== attempt.worker) return
  const task = p.tasks.find((task) => task.attempts?.includes(attempt))
  const history = task?.attempts
  if (!task || !history || (commandTask && task.id !== commandTask)) return
  const runs = [...p.tasks, ...(p.messages ?? [])].flatMap((row) => row.attempts ?? [])
  // Native turn IDs can repeat across profiles. Both ends of this link
  // are Relay attempt IDs, so only those IDs must be unique here.
  const source = unique(runs, note.attempt)
  if (
    !source ||
    ((note.skipDeferred !== undefined ||
      note.onlyDeferred !== undefined ||
      note.holdForBrief !== undefined) &&
      (p.demo || task.planOnly || !identifier(task.id) || !ownsRun(p, source) || !ownsRun(p, attempt))) ||
    unique(p.tasks, task.id) !== task ||
    unique(runs, attempt.id) !== attempt ||
    !history.slice(0, history.indexOf(attempt)).includes(source) ||
    !['failed', 'interrupted'].includes(source.status) ||
    !source.worker ||
    source.worker === attempt.worker ||
    !timestamp(attempt.startedAt) ||
    !timestamp(source.startedAt) ||
    source.startedAt > attempt.startedAt ||
    (source.endedAt !== undefined &&
      (!timestamp(source.endedAt) || source.endedAt < source.startedAt || source.endedAt > attempt.startedAt))
  )
    return
  if (note.onlyDeferred !== undefined) {
    // A failed bind can intervene, but the choice cannot span a different
    // recipient or another submission of the moved assignment.
    const between = history.slice(history.indexOf(source) + 1, history.indexOf(attempt))
    if (
      ('planning' in source && source.planning) ||
      ('planning' in attempt && attempt.planning) ||
      between.some((prior) => prior.worker !== attempt.worker || prior.turn || prior.moveNote)
    )
      return
  }
  return source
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

// The dispatch and its selected subset are historical. Only the current
// message receipt can link an attachment to this particular Relay attempt.
function moveInfo(p: Props['p'], attempt: Attempt, commandTask?: string) {
  const note = attempt.moveNote
  const source = note && moveSource(p, attempt, commandTask)
  const queue = note?.skipDeferred !== undefined || note?.onlyDeferred !== undefined
  const valid = queue
    ? !!source &&
      attempt.skippedDeferred !== undefined &&
      matchesDeferredChoice(note, attempt.skippedDeferred, attempt.deferred)
    : attempt.skippedDeferred === undefined
  return { source, queue, valid }
}

function queueReceipt(attempt: Attempt) {
  const selected = attempt.moveNote?.onlyDeferred
  const count = attempt.skippedDeferred
  if (selected) {
    const included = attempt.deferred?.length ?? 0
    return `${selected.length} selected · ${included} included at dispatch · ${count} left for later`
  }
  return count + (count === 1 ? ' message' : ' messages') + ' left for later at dispatch'
}

function MoveReceipt({
  p,
  open,
  attempt,
  move,
}: Pick<Props, 'p' | 'open'> & { attempt: Attempt; move: ReturnType<typeof moveInfo> }) {
  const note = attempt.moveNote
  if (!note) return null
  const { source, queue, valid } = move
  const owner = source && unique(p.workers, source.worker)
  const guarded = note.holdForBrief === true
  const localChoice = guarded || queue
  const destination = note.worker && note.worker === attempt.worker && (!localChoice || ownsRun(p, attempt))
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
              Source attempt · <bdi title={source.worker}>{owner?.name || 'Agent unavailable'}</bdi>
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
export function AttemptHistory({ p, open, attempts, commandTask }: Props) {
  if (!attempts?.length) return null
  const recent = [...attempts].sort((a, b) => b.startedAt - a.startedAt)
  // The assignment may now belong to someone else. Never fall back to
  // "You" or to a different worker with a reused name.
  const owners = new Map<string, Worker | undefined>()
  for (const w of p.workers) owners.set(w.id, owners.has(w.id) ? undefined : w)
  const history = recent.map((attempt) => ({ attempt, move: moveInfo(p, attempt, commandTask) }))
  const lookup = recent.some((a) => a.deferred?.length) ? deferredAttachments(p) : undefined
  function attachments(a: Attempt) {
    if (a.deferred === undefined || a.moveNote?.skipDeferred === true) return null
    if (!Array.isArray(a.deferred)) return <span className="rd-muted">Deferred attachment unverified</span>
    return [...new Set(a.deferred)].map((id, index) => {
      const link = lookup?.(id)
      if (!link || link.attempt !== a || (commandTask && link.task.id !== commandTask))
        return (
          <span className="rd-muted" key={'missing-' + index}>
            {a.turn ? 'Deferred attachment unverified' : 'Delivery unconfirmed for this run'}
          </span>
        )
      const { message, confirmed } = link
      const sender = message.from ? owners.get(message.from) : undefined
      const duplicate =
        sender && p.workers.some((w) => w !== sender && w.name?.toLowerCase() === sender.name?.toLowerCase())
      return (
        <button
          key={'message-' + id}
          type="button"
          className="rd-row"
          onClick={() => open({ kind: 'message', id })}
        >
          <span className="rd-fill">
            {confirmed ? 'Attached' : 'Delivery unconfirmed ·'} {message.kind} from{' '}
            <bdi>{sender ? sender.name + (duplicate ? ' (' + sender.id + ')' : '') : 'You'}</bdi> ·{' '}
            {message.text.slice(0, 90)}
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
  return (
    <details className="rd-deps rd-evidence">
      <summary>
        <History size={16} />
        <span>Run history ({recent.length})</span>
        <span className="rd-muted rd-fill rd-ellipsis" title={change(recent[0])}>
          {change(recent[0])}
        </span>
        <ChevronRight size={15} />
      </summary>
      {history.map(({ attempt: a, move }) => (
        <article key={a.id} className="rd-stack rd-tight" data-attempt={a.id} tabIndex={-1}>
          <div className="rd-inline rd-space">
            <span className="rd-name" title={a.worker}>
              {owners.get(a.worker)?.name || 'Agent unavailable'}
              {owners.get(a.worker)?.archived && ' · Archived'}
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
          {a.moveNote && <MoveReceipt p={p} open={open} attempt={a} move={move} />}
          {a.goal?.text && (
            <details>
              <summary>Worker goal at dispatch · v{a.goal.revision}</summary>
              <p className="rd-copy">{a.goal.text}</p>
            </details>
          )}
          {a.brief && <BriefReceipt p={p} open={open} receipt={a.brief} />}
          <code>{a.cwd}</code>
          <GitState title="Before" value={a.before} />
          <GitState title="After" value={a.after} />
          {commandTask && <AttemptCommands task={commandTask} attempt={a} />}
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
              title={v.revision}
              onClick={() => open({ kind: 'task', id: v.task })}
            >
              <CheckCircle2 size={14} />
              <span>
                Verified {short(v.revision)} from {p.tasks.find((t) => t.id === v.task)?.title || v.task}
              </span>
            </button>
          ))}
          {a.turn && <span className="rd-muted">Turn {a.turn}</span>}
          {!p.demo && owners.get(a.worker) && <CompareRun attempt={a} open={open} />}
        </article>
      ))}
    </details>
  )
}
