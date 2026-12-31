import { RefreshCw, Workflow as Icon, X } from 'lucide-react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { deskRequest } from '../desks/data'
import { protectWork } from '../protectWork'
import { WorkflowDetails, WorkflowExamples } from './WorkflowExamples'
import { WorkflowPreview } from './WorkflowPreview'
import {
  validHistory,
  validPreview,
  validWorkflow,
  type Example,
  type History,
  type Payload,
  type Request,
  type Saved,
  type Workflow,
} from './WorkflowModel'
import './WorkflowLearning.css'

type Review =
  | { kind: 'correct'; example: Example }
  | { kind: 'forget'; example?: Example }
  | { kind: 'remove'; item: Saved }
  | { kind: 'preview'; payload: Payload; ticket: string }
  | { kind: 'draft'; workflow: Workflow; draft: string }
  | { kind: 'empty' }

type Props = { space: string; name: string; close: () => void }

function confirmed(next: History, before: History, request: Request, review?: Review) {
  if (next.revision <= before.revision) return false
  switch (request.action) {
    case 'settings':
      return next.enabled === request.enabled
    case 'forget':
      return !next.examples.some((e) => request.id === '*' || e.id === request.id)
    case 'correct':
      return next.examples.some((e) => e.id === request.id && (e.correction ?? '') === request.correction)
    case 'remove':
      return !next.saved.some((item) => item.id === request.id)
    case 'save':
      return (
        review?.kind === 'draft' &&
        next.saved.some((item) => JSON.stringify(item.workflow) === JSON.stringify(review.workflow))
      )
    default:
      return false
  }
}

export default function WorkflowLearning({ space, name, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const [snapshot, setSnapshot] = useState<History>()
  const [review, setReview] = useState<Review>()
  const [loading, setLoading] = useState<Request['action']>()
  const [error, setError] = useState('')
  const [selected, select] = useState<string[]>([])
  const [account, choose] = useState('default')
  const [text, edit] = useState('')
  const [discard, ask] = useState(false)
  const dirty = review?.kind === 'correct' && text !== (review.example.correction ?? '')
  const busy = !!loading
  const saving = busy && loading !== 'inspect'
  function begin(next: Review) {
    trigger.current = document.activeElement as HTMLElement
    setError('')
    setReview(next)
    if (next.kind === 'correct') edit(next.example.correction ?? '')
  }
  function leave() {
    setReview(undefined)
    ask(false)
    edit('')
    setError('')
  }
  function back() {
    if (saving) return
    if (!review) return close()
    if (discard) return ask(false)
    if (dirty || review.kind === 'draft') return ask(true)
    leave()
  }

  const request = useCallback(
    async (body: Request, before?: History, current?: Review) => {
      if (pending.current) return
      const controller = new AbortController()
      pending.current = controller
      const { action } = body
      setLoading(action)
      setError('')
      const timer = window.setTimeout(() => controller.abort(), action === 'analyze' ? 180000 : 15000)
      try {
        const expected = action === 'analyze' || action === 'inspect' ? undefined : before?.revision
        const { result } = await deskRequest('/workflows', { space, ...body, expected }, controller.signal)
        if (controller.signal.aborted) throw Error()
        if (action === 'preview' && before) {
          const examples = body.ids.map((id) => before.examples.find((e) => e.id === id)!)
          if (typeof result?.ticket !== 'string' || !result.ticket || !validPreview(result.payload, examples))
            throw Error('The preview doesn’t match the selected examples. Refresh and try again.')
          setReview({ kind: 'preview', ticket: result.ticket, payload: result.payload })
        } else if (action === 'analyze') {
          if (result?.workflow === null) setReview({ kind: 'empty' })
          else if (validWorkflow(result?.workflow) && typeof result.draft === 'string' && result.draft)
            setReview({ kind: 'draft', workflow: result.workflow, draft: result.draft })
          else throw Error('Couldn’t verify the draft. Preview the examples again.')
        } else {
          if (!validHistory(result, space) || (before && !confirmed(result, before, body, current)))
            throw Error()
          setSnapshot(result)
          select([])
          leave()
        }
      } catch (cause) {
        if (pending.current !== controller) return
        if (action === 'analyze') setReview(undefined) // Never replay a provider ticket.
        if (action === 'inspect' || action === 'settings' || action === 'analyze') setSnapshot(undefined)
        const message = cause instanceof Error && !controller.signal.aborted && cause.message
        setError(
          action === 'analyze'
            ? (message || 'No draft received.') + ' Refresh examples and preview again before sending.'
            : message ||
                (action === 'inspect'
                  ? 'Couldn’t load examples. Refresh to try again.'
                  : 'Change unconfirmed. Refresh to check the latest examples.'),
        )
      } finally {
        clearTimeout(timer)
        if (pending.current === controller) {
          pending.current = null
          setLoading(undefined)
        }
      }
    },
    [space],
  )
  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    void request({ action: 'inspect' })
    return () => {
      pending.current?.abort()
      pending.current = null
      box.close()
    }
  }, [request])
  useLayoutEffect(() => {
    const guard = protectWork()
    guard(dirty || saving || review?.kind === 'draft')
    return () => guard(false)
  }, [dirty, saving, review])
  useLayoutEffect(() => {
    const box = dialog.current!
    if (error) box.querySelector<HTMLElement>('.memory-error')?.focus()
    else if (review) {
      box.querySelector<HTMLElement>('.memory-review :is(textarea, h2)')?.focus()
      box.querySelector('.memory-body')?.scrollTo(0, 0)
    } else if (trigger.current) {
      const target = trigger.current
      trigger.current = null
      if (target.isConnected && !target.matches(':disabled')) target.focus()
      else box.querySelector('button')?.focus()
    }
  }, [review, discard, error])
  const send = (body: Request) => void request(body, snapshot, review)
  const affected =
    (review?.kind === 'correct' || review?.kind === 'forget') &&
    snapshot?.saved.filter((item) => !review.example || item.ids.includes(review.example.id))
  return createPortal(
    <dialog
      ref={dialog}
      className="memory-dialog workflow-dialog"
      aria-label="Workflow learning"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        back()
      }}
    >
      <div className="memory-header">
        <span className="memory-icon">
          <Icon size={21} />
        </span>
        <div>
          <h1>Workflow learning</h1>
          <p>
            <bdi>{name}</bdi> · On this device
          </p>
        </div>
        {!review && (
          <button
            className="icon-btn"
            aria-label="Refresh examples"
            title="Refresh examples"
            disabled={busy}
            onClick={() => void request({ action: 'inspect' })}
          >
            <RefreshCw size={16} />
          </button>
        )}
        <button
          className="icon-btn"
          aria-label={review ? 'Back to examples' : 'Close workflow learning'}
          disabled={saving}
          onClick={back}
        >
          <X size={18} />
        </button>
      </div>
      <div className="memory-body" aria-busy={busy}>
        {error && (
          <div className="memory-error" tabIndex={-1} role="alert">
            {error}
          </div>
        )}
        {!snapshot && busy && <p role="status">Loading examples…</p>}
        {snapshot && (
          <div hidden={!!review} className="workflow-list">
            <WorkflowExamples
              snapshot={snapshot}
              busy={busy}
              selected={selected}
              select={select}
              enable={(enabled) => send({ action: 'settings', enabled })}
              correct={(example) => begin({ kind: 'correct', example })}
              forget={(example) => begin({ kind: 'forget', example })}
              remove={(item) => begin({ kind: 'remove', item })}
              preview={() => {
                trigger.current = document.activeElement as HTMLElement
                send({ action: 'preview', ids: selected })
              }}
            />
          </div>
        )}
        {review && (
          <section className="memory-review">
            {discard ? (
              <>
                <h2 tabIndex={-1}>{dirty ? 'Discard your correction?' : 'Dismiss this draft?'}</h2>
                <div className="memory-actions">
                  <button className="btn" onClick={back}>
                    Keep reviewing
                  </button>
                  <button className="btn memory-danger" onClick={leave}>
                    Discard
                  </button>
                </div>
              </>
            ) : review.kind === 'preview' ? (
              <WorkflowPreview
                busy={busy}
                payload={review.payload}
                account={account}
                choose={choose}
                stop={() => pending.current?.abort()}
                back={back}
                send={() => send({ action: 'analyze', ticket: review.ticket, account })}
              />
            ) : review.kind === 'empty' ? (
              <>
                <h2 tabIndex={-1}>No common workflow found</h2>
                <p>Try examples with a similar goal and outcome.</p>
                <div className="memory-actions">
                  <button className="btn" onClick={back}>
                    Back to examples
                  </button>
                </div>
              </>
            ) : review.kind === 'draft' ? (
              <>
                <h2 tabIndex={-1}>Review the draft</h2>
                <p>
                  Check the steps against your work. Save for reference in this workspace within 30 minutes.
                  Nothing runs automatically.
                </p>
                <WorkflowDetails workflow={review.workflow} />
                <div className="memory-actions">
                  <button className="btn" disabled={busy} onClick={leave}>
                    Dismiss draft
                  </button>
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={() => send({ action: 'save', draft: review.draft })}
                  >
                    Save workflow
                  </button>
                </div>
              </>
            ) : (
              <>
                {review.kind === 'remove' ? (
                  <>
                    <h2 tabIndex={-1}>Remove this workflow?</h2>
                    <p>
                      <bdi>{review.item.workflow.title}</bdi> will be removed. The examples stay here.
                    </p>
                  </>
                ) : review.kind === 'correct' ? (
                  <>
                    <p className="memory-text memory-sample" dir="auto">
                      {review.example.result}
                    </p>
                    <label>
                      What should change next time?
                      <textarea
                        rows={4}
                        disabled={busy}
                        maxLength={400}
                        value={text}
                        onChange={(e) => edit(e.target.value)}
                      />
                      <span>Stored with this example. Clear to remove. {text.length}/400</span>
                    </label>
                  </>
                ) : (
                  <>
                    <h2 tabIndex={-1}>
                      {review.example ? 'Forget this example?' : 'Forget all examples here?'}
                    </h2>
                    {review.example && (
                      <p className="memory-text memory-sample" dir="auto">
                        {review.example.request}
                      </p>
                    )}
                    <p>
                      Examples and their corrections will be permanently deleted. Your work and traces stay in
                      place.
                    </p>
                  </>
                )}
                {!!affected && !!affected.length && (
                  <p>
                    This also removes {affected.map((item) => '“' + item.workflow.title + '”').join(', ')}{' '}
                    from saved workflows.
                  </p>
                )}
                <div className="memory-actions">
                  <button className="btn" disabled={busy} onClick={back}>
                    Cancel
                  </button>
                  {review.kind === 'correct' ? (
                    <button
                      className="btn primary"
                      disabled={busy || text.trim() === (review.example.correction ?? '')}
                      onClick={() =>
                        send({ action: 'correct', id: review.example.id, correction: text.trim() })
                      }
                    >
                      {text.trim() ? 'Save correction' : 'Remove correction'}
                    </button>
                  ) : (
                    <button
                      className="btn memory-danger"
                      disabled={busy}
                      onClick={() =>
                        send(
                          review.kind === 'remove'
                            ? { action: 'remove', id: review.item.id }
                            : { action: 'forget', id: review.example?.id ?? '*' },
                        )
                      }
                    >
                      Confirm removal
                    </button>
                  )}
                </div>
              </>
            )}
          </section>
        )}
      </div>
    </dialog>,
    document.body,
  )
}
