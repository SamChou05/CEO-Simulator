import { useImperativeHandle, type Ref, useId, useLayoutEffect, useRef, useState } from 'react'
import { Pencil, Target } from 'lucide-react'
import type { Worker } from '../types'
import { usePanel } from './context'
import './worker-goal.css'

type Draft = { text: string; revision: number; clearing?: boolean }
const limit = 2000

export type OpenGoal = (text?: string) => boolean

export function WorkerGoal({ worker, opener }: { worker: Worker; opener?: Ref<OpenGoal> }) {
  const { run, busy, p } = usePanel()
  const [draft, setDraft] = useState<Draft>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const restore = useRef(false)
  const id = useId()
  const saved = worker.goal?.text || ''
  const revision = worker.goal?.revision ?? 0
  const turn = worker.run
  const previous = turn?.settings && !turn.checking && (turn.goal?.text || '') !== saved
  const tooLong = !!draft && draft.text.length > limit
  const stale = draft && draft.revision !== revision
  const confirming = draft?.clearing && !stale

  useLayoutEffect(() => {
    if (!draft && restore.current) {
      restore.current = false
      trigger.current?.focus()
    }
  }, [draft])

  useImperativeHandle(opener, () => (text) => {
    if (worker.archived || busy) return false
    if (draft) {
      editor.current?.focus()
      return !text
    }
    setDraft({ text: text || saved, revision })
    return true
  })

  function cancel() {
    restore.current = true
    setDraft(undefined)
  }
  function keepEditing() {
    if (draft) setDraft({ text: draft.text, revision })
    editor.current?.focus()
  }
  function save() {
    if (!draft || stale || busy || worker.archived) return
    const text = confirming ? '' : draft.text.trim()
    if ((!text && !confirming) || text === saved || text.length > limit) return
    run('workerGoal', { worker: worker.id, text, expectedRevision: draft.revision }, cancel)
  }

  if (worker.archived) {
    return saved ? (
      <details className="rd-worker-goal">
        <summary>Saved goal</summary>
        <p className="rd-copy">{saved}</p>
      </details>
    ) : null
  }

  return (
    <div
      className="rd-worker-goal"
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || !draft) return
        event.preventDefault()
        if (!busy) confirming ? keepEditing() : cancel()
      }}
    >
      {!draft ? (
        <button
          type="button"
          className="rd-goal-summary"
          ref={trigger}
          aria-label={saved ? 'Edit goal' : 'Set goal'}
          aria-describedby={saved ? id : undefined}
          onClick={() => setDraft({ text: saved, revision })}
        >
          <Target size={14} />
          {saved ? (
            <>
              Goal
              <span id={id} className="rd-ellipsis rd-fill">
                {saved}
              </span>
              <Pencil size={12} />
            </>
          ) : (
            'Set goal'
          )}
        </button>
      ) : (
        <div className="rd-goal-editor rd-stack rd-tight">
          <div className="rd-inline">
            <Target size={14} />
            <label className="rd-fill rd-name" htmlFor={id + '-goal'}>
              Agent goal
            </label>
            <span className="rd-muted">
              {draft.text.length} / {limit}
            </span>
          </div>
          <textarea
            ref={editor}
            autoFocus
            id={id + '-goal'}
            aria-describedby={id}
            placeholder="What should this agent aim for across assignments?"
            rows={3}
            maxLength={limit}
            aria-invalid={tooLong || undefined}
            value={draft.text}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            readOnly={busy || confirming}
          />
          {tooLong && !confirming && (
            <p role="alert" className="rd-warn">
              Shorten the goal to {limit} characters before saving. Your text is still here.
            </p>
          )}
          <p className="rd-muted" id={id} hidden={!!confirming || !!stale}>
            {p.demo ? 'Saved as an example in this demo.' : 'Applies to future assignments only.'} Saving
            won’t start work or change a running turn.
          </p>
          {stale && (
            <div role="alert" className="rd-box rd-callout">
              <strong>The goal changed while you were editing.</strong>
              {saved ? <p className="rd-copy">Now saved · {saved}</p> : 'The saved goal was cleared.'}
            </div>
          )}
          {confirming && (
            <p role="alert">
              Clear the goal and discard edits? Earlier goals can remain in thread and fork history.
            </p>
          )}
          <div className="rd-inline rd-wrap rd-goal-actions">
            {saved && !stale && !confirming && (
              <button
                type="button"
                className="rd-link rd-warn"
                disabled={busy}
                onClick={() => {
                  setDraft({ ...draft, clearing: true })
                  cancelButton.current?.focus()
                }}
              >
                Clear goal
              </button>
            )}
            <span className="rd-fill" />
            <button
              type="button"
              className="rd-btn rd-mini"
              disabled={busy}
              ref={cancelButton}
              onClick={confirming ? keepEditing : cancel}
            >
              {confirming ? 'Keep editing' : 'Cancel'}
            </button>
            {stale ? (
              <button type="button" className="rd-btn rd-mini" disabled={busy} onClick={keepEditing}>
                Keep my draft
              </button>
            ) : (
              <button
                type="button"
                key={confirming ? 'clear' : 'save'}
                className={confirming ? 'rd-danger rd-mini' : 'rd-primary rd-mini'}
                disabled={
                  busy || (!confirming && (tooLong || !draft.text.trim() || draft.text.trim() === saved))
                }
                onClick={save}
              >
                {confirming ? 'Confirm clear' : 'Save goal'}
              </button>
            )}
          </div>
        </div>
      )}
      {previous &&
        (turn.goal?.text ? (
          <details className="rd-muted">
            <summary>Current turn uses an earlier goal</summary>
            <p className="rd-copy">{turn.goal.text}</p>
          </details>
        ) : (
          <p className="rd-muted">Current turn started without a goal.</p>
        ))}
    </div>
  )
}
