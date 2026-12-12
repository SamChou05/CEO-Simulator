import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Check, ChevronRight, Send, TriangleAlert } from 'lucide-react'
import { Avatar } from '../Avatar'
import { by } from '../model'
import type { Action, Issue, Project } from '../types'
import { answerScope, groupAnswer, impactedTasks, type DecisionGroup } from './decisions.mjs'
import { projectLabel, type Jump } from './Review'
import './shared-answer.css'

export type ActFor = (project: string) => Action
type Props = {
  original: DecisionGroup
  current?: DecisionGroup
  actFor?: ActFor
  done: () => void
  jump: Jump
}
type Result = { resolved?: string[]; remaining: string[]; error?: string }
type Recipient = { project: Project; issue: Issue }

function Owner({ project, issue }: Recipient) {
  const worker = by(project, issue.worker)
  const task = project.tasks.find((t) => t.id === issue.task)
  return (
    <>
      <Avatar skin={worker?.skin} size={23} />
      <span className="ac-grow">
        <strong>{worker?.name}</strong>
        <small>{task?.title || worker?.role}</small>
      </span>
    </>
  )
}

function Outcome({
  project,
  issues,
  result,
  answer,
  jump,
  done,
}: {
  project: Project
  issues: Issue[]
  result: Result
  answer: string
  jump: Jump
  done: () => void
}) {
  const complete = result.resolved?.length
  return (
    <>
      <div className="ac-scroll ac-outcome">
        <h3 className="ac-line" role="status">
          {complete === issues.length ? <Check size={18} /> : <TriangleAlert size={18} />}
          {complete == null
            ? 'Delivery unconfirmed'
            : complete + ' of ' + issues.length + ' questions answered'}
        </h3>
        {result.error && (
          <p className="ac-warning" role="alert">
            {result.error}
          </p>
        )}
        {!!result.remaining.length && (
          <p className="ac-muted">Check the remaining questions individually before sending again.</p>
        )}
        <p className="ac-answer-copy">{answer}</p>
        {issues.map((issue) => (
          <button
            key={issue.id}
            className="ac-line"
            onClick={() => jump(project, { kind: 'issue', id: issue.id })}
          >
            <Owner project={project} issue={issue} />
            {result.resolved?.includes(issue.id) ? 'Answered' : 'Review'}
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
      <div className="ac-line ac-batch-actions">
        <button autoFocus className="btn primary" onClick={done}>
          Done
        </button>
      </div>
    </>
  )
}

export function SharedAnswer({ original, current, actFor, done, jump }: Props) {
  const { project, issues } = original
  const [scope] = useState(() => answerScope(original))
  const [ids, setIds] = useState(() => (issues.length <= 25 ? issues.map((i) => i.id) : []))
  const [answer, setAnswer] = useState('')
  const [confirm, setConfirm] = useState(false)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<Result>()
  const submitted = useRef(false)
  const selected = useMemo(() => issues.filter((i) => ids.includes(i.id)), [issues, ids])
  const downstream = useMemo(
    () =>
      impactedTasks(
        project,
        selected.flatMap((i) => (i.task ? [i.task] : [])),
      ),
    [project, selected],
  )
  const currentScope = useMemo(() => current && answerScope(current), [current])
  const stale = !actFor || !scope || scope !== currentScope
  const valid = !stale && ids.length >= 2 && ids.length <= 25 && !!answer.trim()

  async function send() {
    if (!confirm || !actFor || submitted.current) return
    // The server stops at the first delivery error. Preserve the order shown
    // during confirmation even if a recipient was deselected and re-added.
    const payload = groupAnswer(
      current,
      scope,
      selected.map((i) => i.id),
      answer,
    )
    if (!payload) return
    submitted.current = true
    setSending(true)
    try {
      const response: Result = await actFor(project.id)('resolveGroup', payload)
      if (!Array.isArray(response?.resolved) || !Array.isArray(response.remaining))
        throw new Error('Relay did not return a delivery report.')
      setResult(response)
    } catch (error) {
      setResult({
        remaining: ids,
        error: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <section className="ac-batch" aria-label="Answer together">
      <div className="ac-batch-title">
        <small>
          {projectLabel(project)} · {result ? 'Shared answer' : confirm ? 'Review answer' : 'Answer together'}
        </small>
        <h2>{issues[0].title.trim()}</h2>
      </div>
      {result ? (
        <Outcome
          project={project}
          issues={selected}
          result={result}
          answer={answer.trim()}
          jump={jump}
          done={done}
        />
      ) : (
        <>
          {!sending && stale && (
            <p className="ac-warning" role="alert">
              These requests changed. Cancel and review the current questions before sending.
            </p>
          )}
          <div className="ac-batch-body" key={confirm ? 'review' : 'compose'}>
            <div className="ac-recipients">
              <h3>
                {confirm ? 'Recipients' : 'Choose questions'}{' '}
                <small>
                  {ids.length} of {issues.length} selected
                </small>
              </h3>
              {(confirm ? selected : issues).map((issue) => {
                const task = original.tasks.find((t) => t.id === issue.task)
                const checked = ids.includes(issue.id)
                return (
                  <section key={issue.id}>
                    <label className="ac-line">
                      {!confirm && (
                        <input
                          type="checkbox"
                          autoFocus={issue === issues[0]}
                          checked={checked}
                          disabled={stale || (!checked && ids.length >= 25)}
                          aria-label={'Include ' + by(project, issue.worker)?.name}
                          onChange={() =>
                            setIds(checked ? ids.filter((id) => id !== issue.id) : [...ids, issue.id])
                          }
                        />
                      )}
                      <Owner project={project} issue={issue} />
                    </label>
                    {issue.reason && <p>{issue.reason}</p>}
                    {issue.recommendation && (
                      <p>
                        <strong>Recommendation</strong> {issue.recommendation}
                      </p>
                    )}
                    {task?.context && task.context !== issue.reason && (
                      <details>
                        <summary>Task context</summary>
                        <p>{task.context}</p>
                      </details>
                    )}
                  </section>
                )
              })}
            </div>
            <div className="ac-compose">
              {confirm ? (
                <>
                  <h3>Shared answer</h3>
                  <p className="ac-answer-copy">{answer.trim()}</p>
                </>
              ) : (
                <label>
                  Shared answer
                  <textarea
                    rows={5}
                    placeholder="Give the selected agents the same direction…"
                    value={answer}
                    readOnly={stale}
                    onChange={(event) => setAnswer(event.target.value)}
                  />
                </label>
              )}
              <p className="ac-muted">
                Relay saves one decision in the project brief. The selected agents may resume work.
              </p>
              {confirm && (
                <button
                  className="btn primary"
                  disabled={sending || !valid}
                  onClick={(event) => {
                    if (event.detail <= 1) void send()
                  }}
                >
                  <Send size={14} />
                  {sending ? 'Sending…' : 'Send to ' + ids.length + ' questions'}
                </button>
              )}
              {downstream.length > 0 && (
                <details open={downstream.length <= 4}>
                  <summary>Downstream work · {downstream.length}</summary>
                  {downstream.map((task) => (
                    <p key={task.id}>
                      {by(project, task.worker)?.name} · {task.title}
                    </p>
                  ))}
                </details>
              )}
            </div>
          </div>
          <div className="ac-line ac-batch-actions">
            <button className="ac-text" disabled={sending} onClick={done}>
              Cancel
            </button>
            {confirm ? (
              <button
                className="btn"
                autoFocus
                disabled={sending}
                onClick={(event) => {
                  if (event.detail <= 1) setConfirm(false)
                }}
              >
                Edit answer
              </button>
            ) : (
              <>
                {(ids.length < 2 || issues.length > 25) && <small>Select 2–25 questions</small>}
                <button className="btn primary" disabled={!valid} onClick={() => setConfirm(true)}>
                  Review answer
                  <ArrowRight size={14} />
                </button>
              </>
            )}
          </div>
        </>
      )}
    </section>
  )
}
