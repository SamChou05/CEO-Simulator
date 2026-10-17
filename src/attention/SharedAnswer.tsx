import { StorageAlert } from '../StorageAlert'
import { useMemo, useRef } from 'react'
import { ArrowRight, Check, ChevronRight, Send, TriangleAlert } from 'lucide-react'
import { by } from '../model'
import type { Issue, Project } from '../types'
import { impactedTasks, type DecisionGroup } from './decisions.mjs'
import { GroupRecipients, Owner, recipientName } from './GroupRecipients'
import { useGroupAnswer, type ActFor, type Result } from './useGroupAnswer'
import { projectLabel, type Jump } from './Review'
import './shared-answer.css'

export type { ActFor } from './useGroupAnswer'
type Props = {
  original: DecisionGroup
  liveProject?: Project
  current?: DecisionGroup
  actFor?: ActFor
  done: () => void
  jump: Jump
}
function Outcome({
  project,
  warning,
  issues,
  result,
  checkSaved,
  checking,
  answer,
  jump,
  done,
}: {
  project: Project
  warning?: React.ReactNode
  issues: Issue[]
  result: Result
  checkSaved?: () => void
  checking: boolean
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
        {warning}
        {result.error && !checking && (
          <p className="ac-warning" role="alert">
            {result.error}
          </p>
        )}
        {checkSaved ? (
          <p className="ac-muted" role="status">
            {checking
              ? 'Checking saved answers…'
              : 'Check the delivery report without sending the answer again.'}
          </p>
        ) : (
          !!result.remaining.length && (
            <p className="ac-muted">Check the remaining questions individually before sending again.</p>
          )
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
        {checkSaved && (
          <button type="button" className="btn" disabled={checking} onClick={checkSaved}>
            Check saved answers
          </button>
        )}
        <button autoFocus className="btn primary" onClick={done}>
          Done
        </button>
      </div>
    </>
  )
}

export function SharedAnswer({ original, liveProject, current, actFor, done, jump }: Props) {
  const { project, issues } = original
  const {
    ids,
    answer,
    selected,
    confirm,
    setConfirm,
    setAnswer,
    setIds,
    stale,
    valid,
    sending,
    result,
    checkSaved,
    checking,
    send,
    remembered,
    temporary,
    discard,
  } = useGroupAnswer(original, current, actFor)
  const editor = useRef<HTMLTextAreaElement>(null)
  const downstream = useMemo(
    () =>
      impactedTasks(
        project,
        selected.flatMap((i) => (i.task ? [i.task] : [])),
      ),
    [project, selected],
  )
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
          warning={
            actFor && liveProject?.storageHold && <StorageAlert projects={[liveProject]} actionFor={actFor} />
          }
          issues={selected}
          result={result}
          checkSaved={checkSaved}
          checking={checking}
          answer={answer.trim()}
          jump={jump}
          done={done}
        />
      ) : (
        <>
          {sending && !confirm && (
            <p className="ac-warning" role="status">
              An earlier answer is still being sent. Wait for the updated questions.
            </p>
          )}
          {!sending && stale && (
            <p className="ac-warning" role="alert">
              These requests changed. Cancel and review the current questions before sending.
            </p>
          )}
          <div className="ac-batch-body" key={confirm ? 'review' : 'compose'}>
            <GroupRecipients
              project={project}
              issues={issues}
              ids={ids}
              confirm={confirm}
              disabled={stale || sending}
              setIds={setIds}
              suggest={
                stale || sending || confirm || answer
                  ? undefined
                  : (text) => {
                      setAnswer(text)
                      editor.current?.focus()
                    }
              }
            />
            <div className="ac-compose">
              {confirm ? (
                <>
                  <h3>Shared answer</h3>
                  <p>
                    To <strong>{selected.map((issue) => recipientName(project, issue)).join(', ')}</strong>
                  </p>
                  {project.cwd && !project.demo && <small>{project.cwd}</small>}
                  <p className="ac-answer-copy">{answer.trim()}</p>
                </>
              ) : (
                <label>
                  Shared answer
                  <textarea
                    ref={editor}
                    rows={5}
                    placeholder="Give the selected agents the same direction…"
                    value={answer}
                    readOnly={stale || sending}
                    onChange={(event) => setAnswer(event.target.value)}
                  />
                </label>
              )}
              {!confirm && !stale && !sending && (remembered || temporary) && (
                <div className="ac-draft-state">
                  <small>
                    {temporary
                      ? 'Large draft. Keep this panel open.'
                      : 'Draft kept in this tab for up to 30 minutes.'}
                  </small>
                  <button
                    className="ac-text"
                    onClick={() => {
                      discard()
                      done()
                    }}
                  >
                    Discard draft
                  </button>
                </div>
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
