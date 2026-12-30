import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import CitedPassage from './CitedPassage'
import RecordConflict from './RecordConflict'
import { recordDraft } from './recordDraft'
import { FileText, Link2, X } from 'lucide-react'
import { draftBase, fieldKeys, fields, type Edit } from './edits'
import type { Change, Citation, Fields, Item, Project, View } from './model'
import { recordLabels } from './recordLabels'

type Props = {
  project: Project
  item: Item
  draft?: Edit
  citation?: Citation
  resumeDrafts: ReactNode
  view?: View
  update: () => void
  close: () => void
  reveal: (id: string) => void
  save: (change: Change) => Promise<void>
}
const limits = { title: 160, status: 100, owner: 100, body: 16_000 }
const labels = { title: 'Title', date: 'Date', status: 'Status', owner: 'Owner', body: 'Notes' }

export default function RecordEditor({
  project,
  item,
  draft,
  citation,
  resumeDrafts,
  view,
  update,
  close,
  reveal,
  save,
}: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const draftWarning = useRef<HTMLParagraphElement>(null)
  const [base, setBase] = useState(draft?.base ?? item.revision)
  const [initial, setInitial] = useState(() => draftBase(item, draft))
  const [values, setValues] = useState(draft?.values ?? fields(item))
  const [session] = useState(() => recordDraft(project.id, item.id, draft, update))
  const phase = useSyncExternalStore(session.subscribe, session.current)
  const saved = phase === 'saved'
  const temporary = phase === 'failed'
  const unconfirmed = phase === 'unconfirmed'
  const removing = phase === 'removeFailed' || phase === 'removing'
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [discard, confirm] = useState(false)
  const stale = base !== item.revision
  // Native maxLength silently drops the end of an insertion before onChange.
  // Keep the complete draft and enforce record limits when committing.
  const warning = useId()
  const overLimit = fieldKeys
    .filter((key) => key !== 'date')
    .filter((key) => values[key].length > limits[key])
  function validation(key: keyof Fields) {
    if (key === 'date') return
    return {
      'data-paste-limit': limits[key],
      ...(overLimit.includes(key) && { 'aria-invalid': true, 'aria-describedby': warning + key }),
    }
  }
  const changed = fieldKeys.filter((key) => values[key] !== item[key])
  const related = project.items.filter((peer) => item.links.includes(peer.id) || peer.links.includes(item.id))
  const references = related.length ? recordLabels(project.items) : undefined
  const label = { ...labels, ...view?.labels }
  useLayoutEffect(() => {
    const el = box.current!
    const trigger = document.activeElement
    const workspace = el.closest<HTMLDialogElement>('.linked-workspace')
    el.showModal()
    return () => {
      el.close()
      // A new board column or timeline date remounts the trigger. Restore
      // keyboard focus to the same record, even when titles are identical.
      if (!workspace?.open || !trigger?.matches('.lk-item') || trigger.isConnected) return
      const card = workspace.querySelector<HTMLButtonElement>(
        '.lk-item[data-record-id="' + CSS.escape(item.id) + '"]',
      )
      card?.focus({ preventScroll: true })
      card?.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [])
  useLayoutEffect(() => {
    if (unconfirmed) draftWarning.current?.scrollIntoView({ block: 'nearest' })
  }, [unconfirmed])
  function edit(next: Fields, revision = base, source = initial) {
    setValues(next)
    setBase(revision)
    setInitial(source)
    fail('')
    confirm(false)
    session.edit(next, revision, source)
  }
  function resolve(next: Fields) {
    if (phase === 'clean') {
      setBase(item.revision)
      setInitial(fields(item))
      setValues(fields(item))
    } else edit(next, item.revision, fields(item))
    const first = fieldKeys.find((key) => next[key] !== item[key]) ?? 'title'
    box.current
      ?.querySelector<HTMLElement>('[data-record-field="' + first + '"] :is(input, textarea)')
      ?.focus()
  }
  async function clear() {
    wait(true)
    confirm(false)
    fail('')
    if (await session.clear()) close()
    else wait(false)
  }
  const canSave =
    !busy &&
    phase !== 'saving' &&
    !unconfirmed &&
    !stale &&
    !overLimit.length &&
    changed.length > 0 &&
    !!values.title.trim()
  async function commit() {
    if (!canSave) return
    wait(true)
    fail('')
    try {
      if (saved && !(await session.stillSaved())) return
      await save({
        id: item.id,
        revision: base,
        patch: Object.fromEntries(changed.map((key) => [key, values[key]])),
        reason: 'Edited in the workspace',
      })
      await clear()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save this record. Your draft is still open.')
    } finally {
      wait(false)
    }
  }
  const canLeave = !busy && (phase === 'clean' || saved)
  return (
    <dialog
      ref={box}
      className="linked-record"
      aria-label="Record details"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy)
          void session.canClose().then((safe) => {
            if (safe) close()
          })
      }}
    >
      <div className="lk-row">
        <h2>{item.title}</h2>
        <button className="icon-btn" disabled={!canLeave} aria-label="Close record" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {citation && <CitedPassage item={item} citation={citation} values={values} labels={label} />}
      {phase === 'clean' && !stale && resumeDrafts && (
        <div className="lk-edits">
          <span>This is the saved record. Editing here starts a separate draft.</span>
          {resumeDrafts}
        </div>
      )}
      {item.source && (
        <details open={!stale}>
          <summary>
            <FileText size={15} />
            {item.source.file} · Line {item.source.row}
          </summary>
          <pre tabIndex={0}>{item.source.text}</pre>
        </details>
      )}
      {stale && !removing && (
        <RecordConflict
          key={item.revision}
          initial={initial}
          latest={item}
          values={values}
          labels={label}
          clean={phase === 'clean'}
          disabled={busy || unconfirmed || phase === 'saving'}
          update={resolve}
        />
      )}
      <fieldset disabled={busy || removing}>
        {fieldKeys.map((key) => (
          <label key={key} data-record-field={key}>
            {label[key]}
            {key === 'body' ? (
              <textarea
                {...validation(key)}
                rows={7}
                value={values.body}
                onChange={(e) => edit({ ...values, body: e.target.value })}
              />
            ) : (
              <input
                type={key === 'date' ? 'date' : 'text'}
                {...validation(key)}
                value={values[key]}
                onChange={(e) => edit({ ...values, [key]: e.target.value })}
              />
            )}
          </label>
        ))}
      </fieldset>
      {overLimit.map((key) => (
        <p key={key} id={warning + key} role="alert">
          {label[key]} has {values[key].length.toLocaleString('en-US')} characters. Shorten it to{' '}
          {limits[key].toLocaleString('en-US')} or fewer to save the record.
        </p>
      ))}
      {!!related.length && (
        <div className="lk-relationships">
          <h3>Linked records</h3>
          {related.map((peer) => (
            <button key={peer.id} disabled={!canLeave} onClick={() => reveal(peer.id)}>
              <Link2 size={14} />
              {references?.get(peer.id) ?? peer.title}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!values.title.trim() && <p role="alert">Enter a title before saving.</p>}
      {saved && !stale && !changed.length && (
        <p>This draft matches the saved record. Choose Discard draft to clear it before undoing a change.</p>
      )}
      {unconfirmed && (
        <p ref={draftWarning} role="alert">
          This draft may have changed or been discarded in another window. Keep a separate copy or discard the
          version open here.{' '}
          <button className="btn" disabled={busy} onClick={() => edit(values)}>
            Keep as separate draft
          </button>
        </p>
      )}
      {temporary && (
        <p role="alert">
          Local storage is full or unavailable. Keep this window open until you save the record or copy your
          changes.{' '}
          <button className="btn" disabled={busy} onClick={() => edit(values)}>
            Retry saving draft
          </button>
        </p>
      )}
      <div className="lk-row lk-foot">
        {removing ? (
          phase === 'removeFailed' ? (
            <>
              <span role="alert">Could not remove the local draft.</span>
              <button className="btn" onClick={session.cancelRemoval}>
                Keep draft
              </button>
              <button className="btn" onClick={clear}>
                Retry removal
              </button>
            </>
          ) : (
            <span role="status">Removing draft…</span>
          )
        ) : discard ? (
          <>
            <span>
              Discard this draft?{' '}
              {navigator.locks
                ? 'Other windows keep their open copies.'
                : 'Relay can’t check whether this copy is open in another window.'}
            </span>
            <button className="btn" onClick={() => confirm(false)}>
              Cancel
            </button>
            <button className="btn" onClick={clear}>
              Discard changes
            </button>
          </>
        ) : (
          <>
            {(saved || temporary || unconfirmed) && (
              <button className="btn" disabled={busy} onClick={() => confirm(true)}>
                Discard draft
              </button>
            )}
            {phase === 'saving' && <span role="status">Saving draft…</span>}
            {saved && !stale && <span role="status">Draft on this device</span>}
            {stale && !unconfirmed && (
              <button
                className="btn"
                disabled={busy}
                onClick={() =>
                  box.current?.querySelector<HTMLElement>('.lk-conflict :is(input, button)')?.focus()
                }
              >
                Review newer changes
              </button>
            )}
            <button className="btn primary" disabled={!canSave} onClick={commit}>
              Save changes
            </button>
          </>
        )}
      </div>
    </dialog>
  )
}
