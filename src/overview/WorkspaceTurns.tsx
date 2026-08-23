import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Gauge } from 'lucide-react'
import type { Action, WorkspaceCapacity } from '../types'
import './workspace-turns.css'

type Props = { capacity: WorkspaceCapacity; waiting: number; act?: Action }
type Limit = Pick<WorkspaceCapacity, 'limit' | 'revision'>
const describe = (limit: number) => (limit ? String(limit) : 'unlimited')

export function WorkspaceTurns({ capacity, waiting, act }: Props) {
  const id = useId()
  const toggle = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const submitting = useRef(false)
  const [draft, edit] = useState<Limit & { text: string }>()
  const [saving, setSaving] = useState(false)
  const [saved, acknowledge] = useState<Limit>()
  const [error, fail] = useState('')

  // The POST may arrive before its snapshot or after another user's change.
  // Never pair old occupancy with a new limit or overwrite a newer revision.
  const syncing = saved && saved.revision > capacity.revision
  const current = syncing ? saved : capacity
  const { occupied, connecting } = capacity
  const stale = draft && (draft.revision !== current.revision || draft.limit !== current.limit)
  const value = Number(draft?.text)
  const invalid = draft && (!/^\d+$/.test(draft.text) || value > 50)
  const canSave = draft && !stale && !saving && !invalid && value !== current.limit

  useLayoutEffect(() => {
    if (document.activeElement !== document.body) return
    if (!draft && saved) toggle.current?.focus()
    else if (draft && error) input.current?.focus()
  }, [draft, saved, error])

  function begin(text = String(current.limit)) {
    edit({ limit: current.limit, revision: current.revision, text })
    fail('')
    input.current?.focus()
  }

  function cancel() {
    edit(undefined)
    toggle.current?.focus()
  }

  async function save() {
    if (!act || !draft || !canSave || submitting.current) return
    submitting.current = true
    setSaving(true)
    fail('')
    try {
      const revision = await act('workspaceCapacity', { limit: value, expectedRevision: draft.revision })
      if (!Number.isSafeInteger(revision) || revision <= draft.revision)
        throw new Error('Update unconfirmed. Review the current limit before trying again.')
      acknowledge({ revision, limit: value })
      edit(undefined)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save the workspace limit.')
    } finally {
      submitting.current = false
      setSaving(false)
    }
  }

  return (
    <section className="ov-card ov-capacity" aria-labelledby={id}>
      <div className="ov-cap-summary">
        <h2 id={id}>
          <Gauge size={16} aria-hidden />
          Workspace turns
        </h2>
        {syncing ? (
          <p role="status">Saved limit · {describe(current.limit)} · Updating usage…</p>
        ) : (
          <p>
            {capacity.limit ? `${occupied} / ${capacity.limit} slots in use` : `${occupied} in use`}
            {!!connecting && ` (${connecting} connecting)`}
            {!capacity.limit && ' · Unlimited'}
            {' · '}
            <span data-waiting={waiting > 0}>{waiting} waiting</span>
            {!draft && saved && (
              <span role="status">
                {saved.revision === capacity.revision && saved.limit === capacity.limit
                  ? ' · Saved'
                  : ' · Changed since your save'}
              </span>
            )}
          </p>
        )}
        {act && (
          <button
            type="button"
            className="btn"
            ref={toggle}
            aria-expanded={!!draft}
            aria-controls={draft ? id + '-editor' : undefined}
            disabled={saving}
            onClick={() => (draft ? cancel() : begin())}
          >
            {draft ? 'Cancel' : 'Edit limit'}
          </button>
        )}
      </div>
      {draft && act && (
        <form
          id={id + '-editor'}
          aria-label="Workspace turn limit"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !event.nativeEvent.isComposing && !saving) {
              event.preventDefault()
              cancel()
            }
          }}
        >
          <p>
            All repositories share this limit. Connecting turns count toward it. It excludes demo work,
            commands and Codex sessions outside Relay.
          </p>
          <p id={id + '-effect'}>
            Raising or removing the limit can start queued work immediately. Lowering it lets submitted turns
            finish.
          </p>
          {stale && !saving ? (
            <div role="alert">
              The limit was edited elsewhere.{' '}
              {draft.limit === current.limit
                ? `It’s back to ${describe(current.limit)}.`
                : `You started at ${describe(draft.limit)}. The current limit is ${describe(current.limit)}.`}
              <button type="button" className="link" onClick={() => begin(draft.text)}>
                Keep my draft
              </button>
            </div>
          ) : (
            error && <p role="alert">{error}</p>
          )}
          <div className="ov-cap-controls">
            <label>
              Concurrent turns
              <input
                autoFocus
                ref={input}
                type="text"
                inputMode="numeric"
                autoComplete="off"
                onFocus={(event) => event.currentTarget.select()}
                aria-invalid={!!invalid}
                aria-describedby={id + '-range ' + id + '-effect'}
                value={draft.text}
                readOnly={saving}
                onChange={(e) => {
                  edit({ ...draft, text: e.target.value })
                  fail('')
                }}
              />
            </label>
            <span id={id + '-range'} data-invalid={!!invalid}>
              0 for unlimited or 1 to 50
            </span>
            <button type="submit" className="btn primary" disabled={!canSave}>
              {saving ? 'Saving…' : 'Save limit'}
            </button>
          </div>
        </form>
      )}
    </section>
  )
}
