import { identifier, timestamp } from '../../server/attempt-evidence.mjs'
import { attemptCheck } from '../checks/attemptCheck'
import { unique, uniqueById } from '../records'
import type { Attempt, Issue, Worker } from '../types'
import { usePanel } from './context'

type Report = NonNullable<Attempt['delegatedReports']>[number]

function Agent({ worker }: { worker: Worker }) {
  const { p, open } = usePanel()
  const namesake = p.workers.some((w) => w !== worker && w.name === worker.name)
  return (
    <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
      <bdi>
        {worker.name}
        {namesake && ' · ' + worker.id}
        {worker.archived && ' · Archived'}
      </bdi>
    </button>
  )
}

function finishedBy(row: Attempt, start: number) {
  const { startedAt, endedAt } = row
  return (
    timestamp(startedAt) && endedAt != null && timestamp(endedAt) && startedAt <= endedAt && endedAt <= start
  )
}

// Only a recorded file start can support this warning. Permission alone is insufficient.
function interruptedFile(row: Attempt) {
  const { endedAt } = row
  return (
    endedAt != null &&
    'unconfirmed' in row &&
    Array.isArray(row.unconfirmed) &&
    row.unconfirmed.some(
      (a) =>
        a?.kind === 'file' &&
        identifier(a.event) &&
        timestamp(a.at) &&
        a.at >= row.startedAt &&
        a.at <= endedAt,
    )
  )
}

export function DelegatedEvidence({ issue, run }: { issue: Issue; run: Attempt }) {
  const { p, open, snapshot } = usePanel()
  const reports = run.delegatedReports
  if (reports === undefined || (Array.isArray(reports) && !reports.length)) return null

  // Only the recorded IDs in this project can identify a historical report.
  // Current owners, dependency lists and latest attempts can all change.
  const attempts = new Set(
    uniqueById([...p.tasks, ...(p.messages ?? [])].flatMap((row) => row.attempts ?? [])),
  )
  if (
    !Array.isArray(reports) ||
    (snapshot && !unique(snapshot.projects, p.id)) ||
    !attempts.has(run) ||
    unique(p.issues, issue.id) !== issue ||
    !unique(p.workers, run.worker) ||
    !issue.acceptance ||
    !finishedBy(run, issue.acceptance.at) ||
    (issue.acceptance?.revision && issue.acceptance.revision !== run.after?.revision) ||
    (issue.turn != null && issue.turn !== run.turn)
  )
    return <p className="rd-muted">Delegated evidence unavailable or ambiguous.</p>

  const card = (ref: Report, index: number) => {
    const unavailable = (
      <p key={index} className="rd-muted">
        Report {index + 1} unavailable or ambiguous.
      </p>
    )
    if (
      ![ref?.task, ref?.worker, ref?.attempt].every(identifier) ||
      reports.some((other, i) => i !== index && (other?.task === ref.task || other?.attempt === ref.attempt))
    )
      return unavailable
    const task = unique(p.tasks, ref.task)
    const worker = unique(p.workers, ref.worker)
    const history = Array.isArray(task?.attempts) ? task.attempts : []
    const attempt = unique(history, ref.attempt)
    if (
      !task ||
      task.id === issue.task ||
      task.parent !== issue.task ||
      !worker ||
      !attempt ||
      !attempts.has(attempt) ||
      attempt.worker !== ref.worker ||
      attempt.status !== 'completed' ||
      !finishedBy(attempt, run.startedAt)
    )
      return unavailable

    const check = identifier(attempt.checkRunId) && attemptCheck(task, attempt)
    const merged =
      !!check &&
      Array.isArray(attempt.verified) &&
      attempt.verified.filter((entry) => {
        if (!entry || entry.integratedRevision !== check.revision || entry.task === task.id) return false
        const linked = reports.filter((row) => row?.task === entry.task)
        if (linked.length !== 1) return false
        const origin = unique(p.tasks, entry.task)
        const source = unique(origin?.attempts ?? [], linked[0].attempt)
        return (
          origin?.parent === issue.task &&
          source &&
          attempts.has(source) &&
          source.worker === linked[0].worker &&
          source.status === 'completed' &&
          finishedBy(source, attempt.startedAt) &&
          source.after?.revision === entry.revision
        )
      })
    const prior = history
      .slice(0, history.indexOf(attempt))
      .reverse()
      .find((a) => a.status === 'interrupted' && attempts.has(a) && finishedBy(a, attempt.startedAt))
    const original = prior && identifier(prior.worker) && unique(p.workers, prior.worker)
    return (
      <article key={index} className="rd-box rd-tight">
        <div className="rd-inline rd-wrap rd-space">
          <button type="button" className="rd-link" onClick={() => open({ kind: 'task', id: task.id })}>
            <bdi>{task.title}</bdi>
          </button>
          <Agent worker={worker} />
        </div>
        <span className="rd-muted">
          Attempt <code>{attempt.id}</code>
        </span>
        {check ? (
          <div>
            <button
              type="button"
              className="rd-link"
              onClick={() => open({ kind: 'task', id: task.id, tab: 'checks', source: check.id })}
            >
              <span>
                Passed before work · <bdi>{check.name}</bdi>
              </span>
            </button>
            <div className="rd-muted">
              Checked revision <code>{check.revision}</code>
            </div>
            {merged &&
              merged.map((entry, i) => (
                <div key={i} className="rd-muted">
                  Reviewed merge includes <code>{entry.revision}</code>
                </div>
              ))}
          </div>
        ) : (
          attempt.checkRunId && <span className="rd-muted">Check record unavailable for this attempt.</span>
        )}
        {prior && (
          <div className="rd-inline rd-wrap rd-muted">
            Earlier attempt interrupted
            {original ? <Agent worker={original} /> : ' · Agent unavailable'}
            {interruptedFile(prior) && <span className="rd-warn">File change completion unconfirmed</span>}
          </div>
        )}
      </article>
    )
  }

  return (
    <section className="rd-stack rd-tight" aria-label="Delegated evidence">
      <h4 className="rd-name">Delegated evidence</h4>
      <p className="rd-muted">
        Linked records for reports sent to this attempt. A passing check applies to its own checkout and
        doesn’t confirm integration.
      </p>
      {reports.map(card)}
    </section>
  )
}
