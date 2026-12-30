import { usePasteLimit } from '../usePasteLimit'
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { protectWork } from '../protectWork'
import { FileText, Link2, X } from 'lucide-react'
import { fieldKeys, fields, forgetEdit, saveEdit, type Edit } from './edits'
import type { Change, Fields, Item, Project, View } from './model'

type Props = {
  project: Project
  item: Item
  draft?: Edit
  resumeDrafts: ReactNode
  view?: View
  update: () => void
  close: () => void
  reveal: (id: string) => void
  save: (change: Change) => Promise<void>
}
const labels = { title: 'Title', date: 'Date', status: 'Status', owner: 'Owner', body: 'Notes' }

export default function RecordEditor({
  project,
  item,
  draft,
  resumeDrafts,
  view,
  update,
  close,
  reveal,
  save,
}: Props) {
  const { onPasteCapture, pasteWarning } = usePasteLimit()
  const box = useRef<HTMLDialogElement>(null)
  const [base, setBase] = useState(draft?.base ?? item.revision)
  const [values, setValues] = useState(draft?.values ?? fields(item))
  const [copy, setCopy] = useState(draft)
  const [temporary, warn] = useState(false)
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [discard, confirm] = useState(false)
  const stale = base !== item.revision
  const changed = fieldKeys.filter((key) => values[key] !== item[key])
  const related = project.items.filter((peer) => item.links.includes(peer.id) || peer.links.includes(item.id))
  const label = { ...labels, ...view?.labels }
  useLayoutEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  useLayoutEffect(() => {
    if (!temporary) return
    const protect = protectWork()
    protect(true)
    return () => protect(false)
  }, [temporary])
  function edit(next: Fields, revision = base) {
    setValues(next)
    setBase(revision)
    fail('')
    confirm(false)
    try {
      setCopy(saveEdit(project.id, item.id, revision, next, copy))
      warn(false)
      update()
    } catch {
      warn(true)
    }
  }
  function clear() {
    try {
      if (copy) forgetEdit(copy)
      update()
      close()
    } catch {
      fail('Could not remove the local draft. Try again.')
    }
  }
  async function commit() {
    if (busy || stale || !changed.length) return
    wait(true)
    fail('')
    try {
      await save({
        id: item.id,
        revision: base,
        patch: Object.fromEntries(changed.map((key) => [key, values[key]])),
        reason: 'Edited in the workspace',
      })
      clear()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save this record. Your draft is still open.')
    } finally {
      wait(false)
    }
  }
  return (
    <dialog
      ref={box}
      className="linked-record"
      onPasteCapture={onPasteCapture}
      aria-label="Record details"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy && !temporary) close()
      }}
    >
      {pasteWarning}
      <div className="lk-row">
        <h2>{item.title}</h2>
        <button className="icon-btn" disabled={temporary || busy} aria-label="Close record" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {!copy && !temporary && !stale && resumeDrafts && (
        <div className="lk-edits">
          <span>This is the saved record. Editing here starts a separate draft.</span>
          {resumeDrafts}
        </div>
      )}
      {item.source && (
        <details open>
          <summary>
            <FileText size={15} />
            {item.source.file} · Line {item.source.row}
          </summary>
          <pre tabIndex={0}>{item.source.text}</pre>
        </details>
      )}
      {stale && (
        <div className="lk-conflict">
          <strong>This record changed. Review the latest version before saving.</strong>
          {changed.map((key) => (
            <p key={key}>
              <b>{label[key]}</b> {item[key] || 'Empty'}
            </p>
          ))}
          <button className="btn" onClick={() => edit(values, item.revision)}>
            Keep my version for review
          </button>
        </div>
      )}
      <fieldset disabled={busy}>
        {fieldKeys.map((key) => (
          <label key={key}>
            {label[key]}
            {key === 'body' ? (
              <textarea
                maxLength={16000}
                rows={7}
                value={values.body}
                onChange={(e) => edit({ ...values, body: e.target.value })}
              />
            ) : (
              <input
                type={key === 'date' ? 'date' : 'text'}
                maxLength={key === 'title' ? 160 : 100}
                value={values[key]}
                onChange={(e) => edit({ ...values, [key]: e.target.value })}
              />
            )}
          </label>
        ))}
      </fieldset>
      {!!related.length && (
        <div className="lk-relationships">
          <h3>Linked records</h3>
          {related.map((peer) => (
            <button key={peer.id} disabled={busy || temporary} onClick={() => reveal(peer.id)}>
              <Link2 size={14} />
              {peer.title}
            </button>
          ))}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {!values.title.trim() && <p role="alert">Enter a title before saving.</p>}
      {copy && !temporary && !stale && !changed.length && (
        <p>This draft matches the saved record. Choose Discard draft to clear it before undoing a change.</p>
      )}
      {temporary && (
        <p role="alert">
          Local storage is full or unavailable. Keep this window open until you save the record or copy your
          changes.
        </p>
      )}
      <div className="lk-row lk-foot">
        {discard ? (
          <>
            <span>Remove this draft?</span>
            <button className="btn" onClick={() => confirm(false)}>
              Cancel
            </button>
            <button className="btn" onClick={clear}>
              Discard changes
            </button>
          </>
        ) : (
          <>
            {(copy || temporary) && (
              <button className="btn" disabled={busy} onClick={() => confirm(true)}>
                Discard draft
              </button>
            )}
            {copy && !temporary && <span role="status">Draft on this device</span>}
            <button
              className="btn primary"
              disabled={busy || stale || !changed.length || !values.title.trim()}
              onClick={commit}
            >
              Save changes
            </button>
          </>
        )}
      </div>
    </dialog>
  )
}
