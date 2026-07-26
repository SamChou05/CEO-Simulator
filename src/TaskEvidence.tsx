import { CheckCircle2, ChevronRight, FileDiff, History, TriangleAlert } from 'lucide-react'
import { by, label } from './model'
import { decisionById, textAt } from './details/decisionHistory'
import { BriefReceipt } from './details/BriefReceipt'
import type { Attempt, DetailProps, Revision } from './types'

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

type Props = Pick<DetailProps, 'p' | 'open'> & { attempts?: Attempt[] }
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
export function AttemptHistory({ p, open, attempts }: Props) {
  if (!attempts?.length) return null
  const recent = [...attempts].sort((a, b) => b.startedAt - a.startedAt)
  function checkEvidence(attempt: Attempt) {
    const id = attempt.checkRunId
    if (!id) return null
    // A retry or reassignment can change the task's latest run. Only show
    // the historical record linked to this attempt, in its original scope.
    const [task, other] = p.tasks.filter((t) =>
      t.attempts?.some((a) => a.id === attempt.id && a.checkRunId === id),
    )
    const [run, duplicate] = task?.checkRuns?.filter((r) => r.id === id) || []
    const ended = new Date(run?.endedAt ?? NaN)
    if (
      other ||
      duplicate ||
      !run ||
      run.status !== 'passed' ||
      (run.code !== undefined && run.code !== 0) ||
      run.signal ||
      run.worker !== attempt.worker ||
      run.cwd !== attempt.cwd ||
      !run.revision ||
      (attempt.before?.revision && attempt.before.revision !== run.revision) ||
      !Number.isFinite(ended.getTime())
    )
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
          Passed {run.name} · {short(run.revision)} ·{' '}
          <time dateTime={ended.toISOString()}>{when(ended.getTime())}</time>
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
      {recent.map((a) => (
        <article key={a.id} className="rd-stack rd-tight">
          <div className="rd-inline rd-space">
            <span className="rd-name">{label(p, a.worker)}</span>
            <span className="rd-pill" data-status={a.status}>
              {a.status}
            </span>
          </div>
          <span className="rd-muted">
            {when(a.startedAt)}
            {a.endedAt && ' – ' + when(a.endedAt)}
          </span>
          {a.settings && (
            <span className="rd-muted">
              {a.settings.model || 'Uses thread settings'}
              {a.settings.effort && ' · ' + a.settings.effort + ' reasoning'}
            </span>
          )}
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
          {a.reason && <p>{a.reason}</p>}
          {checkEvidence(a)}
          {a.deferred?.map((id) => {
            const note = p.messages.find((m) => m.id === id && m.to === a.worker)
            if (!note) return null
            return (
              <button key={id} className="rd-row" onClick={() => open({ kind: 'message', id })}>
                <span className="rd-fill">
                  Attached {note.kind} from {label(p, note.from)} · {note.text.slice(0, 90)}
                </span>
                <ChevronRight size={14} />
              </button>
            )
          })}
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
          {!p.demo && by(p, a.worker) && <CompareRun attempt={a} open={open} />}
        </article>
      ))}
    </details>
  )
}
