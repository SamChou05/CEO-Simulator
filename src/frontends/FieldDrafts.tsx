import { useLayoutEffect, useRef, useState } from 'react'
import { Clipboard, History, X } from 'lucide-react'
import { acceptsDraftField, matchDraftField, type DraftControl } from './draftFields'
import {
  keepReviewedFields,
  localHistory,
  onlyInMemory,
  removeDraft,
  retryDraft,
  useFieldHistory,
} from './fieldHistory'
import type { AppDraft, DraftField } from './draftStore'
import { visibleJSON } from './reviewValues'
import './field-drafts.css'

export type Transfer = { field: DraftField; target: DraftControl }
export type Fill = (items: Transfer[], reviewed?: boolean) => Promise<number>

const describe = (f: DraftField) => (f.kind === 'checkbox' ? (f.checked ? 'Checked' : 'Unchecked') : f.value)
const same = (a: AppDraft, b: AppDraft) =>
  a.id === b.id &&
  a.reviewed === b.reviewed &&
  a.updated === b.updated &&
  JSON.stringify(a.fields) === JSON.stringify(b.fields)

export default function FieldDrafts({
  space,
  controls,
  fill,
}: {
  space: string
  controls?: DraftControl[]
  fill?: Fill
}) {
  const history = useFieldHistory(space)
  const [open, setOpen] = useState(false)
  const [message, inform] = useState('')
  const temporary = history.some((d) => onlyInMemory(space, d.id))
  if (!history.length && !message && !open) return null
  return (
    <div className="field-history">
      {history.length > 0 && (
        <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(true)}>
          <History size={14} /> Field drafts ({history.length})
        </button>
      )}
      {temporary ? (
        <span role="alert">Some edits are only in this tab. Review them before leaving.</span>
      ) : (
        <span role="status">{message || 'Your edits are kept in this browser.'}</span>
      )}
      {open && (
        <Recovery
          space={space}
          drafts={history}
          controls={controls}
          fill={fill}
          close={(result = '') => {
            setOpen(false)
            inform(result)
          }}
        />
      )}
    </div>
  )
}

function Recovery({
  space,
  drafts,
  controls,
  fill,
  close,
}: {
  space: string
  drafts: AppDraft[]
  controls?: DraftControl[]
  fill?: Fill
  close: (result?: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [selection, choose] = useState<AppDraft | undefined>(drafts[0])
  const [notice, inform] = useState('')
  const [deleting, confirm] = useState(false)
  const [busy, wait] = useState(false)
  const draft = selection
  const stale = !!draft && !drafts.some((d) => same(d, draft))
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  function change(next?: AppDraft) {
    choose(next)
    confirm(false)
    inform('')
  }
  function remove() {
    if (!draft || !removeDraft(space, draft)) {
      inform('The draft changed. Reopen field drafts to review it.')
      return
    }
    const next = localHistory(space)[0]
    if (next) change(next)
    else close()
  }
  return (
    <dialog
      ref={dialog}
      className="field-dialog"
      aria-label="Field drafts"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2>Field drafts</h2>
        <button className="icon-btn" disabled={busy} aria-label="Close field drafts" onClick={() => close()}>
          <X size={18} />
        </button>
      </header>
      <p>
        These edits stay in this browser. Copy any value, or choose which fields to fill in the open app. Your
        original draft stays here.
      </p>
      {draft && (
        <>
          <label>
            Choose a draft
            <select
              value={stale ? '' : draft.id}
              disabled={busy}
              onChange={(e) => change(drafts.find((d) => d.id === e.target.value))}
            >
              {stale && (
                <option disabled value="">
                  Choose the latest draft
                </option>
              )}
              {drafts.map((d, i) => (
                <option key={d.id} value={d.id}>
                  {i + 1} · {onlyInMemory(space, d.id) ? 'This tab · ' : d.reviewed ? 'Reviewed · ' : ''}
                  {d.app}
                  {d.preview ? ' (preview)' : ''} · {new Date(d.updated).toLocaleString()} ·{' '}
                  {d.fields[0]?.label}
                </option>
              ))}
            </select>
          </label>
          {stale && (
            <p role="alert">This draft has changed in another window. Select a current draft to continue.</p>
          )}
          {notice && <p role="status">{notice}</p>}
          <Review
            key={draft.id + ':' + draft.updated}
            draft={draft}
            space={space}
            controls={controls ?? []}
            fill={!stale && !deleting ? fill : undefined}
            close={close}
            busy={busy}
            wait={wait}
            inform={inform}
          />
          {!draft.reviewed && !deleting && onlyInMemory(space, draft.id) && (
            <div className="session-manual">
              <small>
                These edits are only in this tab. Free up browser storage or copy the values before leaving.
              </small>
              <button
                className="btn"
                type="button"
                disabled={busy || stale}
                onClick={() => {
                  inform(
                    retryDraft(space, draft)
                      ? 'Draft saved in this browser.'
                      : 'Could not save. Your edits are still in this tab.',
                  )
                }}
              >
                Retry save
              </button>
            </div>
          )}
          {draft.reviewed && !deleting && onlyInMemory(space, draft.id) && (
            <div className="session-manual">
              <small>
                These edits may contain private action results. Only this tab has them. Saving keeps all
                fields in this browser profile.
              </small>
              <details key={draft.id + ':' + draft.updated}>
                <summary>Review and save all fields</summary>
                <code dir="ltr">{visibleJSON(JSON.stringify(draft.fields))}</code>
                <button
                  className="btn"
                  type="button"
                  disabled={busy || stale}
                  onClick={(e) => {
                    if (!e.isTrusted) return
                    const copy = keepReviewedFields(space, draft)
                    if (copy) {
                      change(copy)
                      inform('Field copy saved. Future edits stay in this tab.')
                    } else
                      inform(
                        'Could not save this field copy. Review the current values and copy them before leaving.',
                      )
                  }}
                >
                  Save field copy
                </button>
              </details>
            </div>
          )}
          {deleting ? (
            <footer>
              <strong>
                {onlyInMemory(space, draft.id)
                  ? 'Delete only this tab’s copy? Saved drafts will stay.'
                  : 'Delete this copy of the draft?'}
              </strong>
              <button className="btn" onClick={() => confirm(false)}>
                Cancel
              </button>
              <button className="btn" disabled={stale} onClick={remove}>
                Delete draft
              </button>
            </footer>
          ) : (
            <button disabled={busy || stale} className="field-remove" onClick={() => confirm(true)}>
              Remove this draft
            </button>
          )}
        </>
      )}
    </dialog>
  )
}

function Review({
  space,
  draft,
  controls,
  fill,
  close,
  busy,
  wait,
  inform,
}: {
  space: string
  draft: AppDraft
  controls: DraftControl[]
  fill?: Fill
  close: (result: string) => void
  busy: boolean
  wait: (v: boolean) => void
  inform: (message: string) => void
}) {
  // Pin the proposal to the exact controls the person inspected. Changes
  // caused by one field during restoration are checked again by the canvas.
  // A picker can switch the record behind an otherwise identical form.
  const differentChoice = draft.fields.some((field) => {
    if (field.kind !== 'select' && field.kind !== 'checkbox') return false
    const match = matchDraftField(field, controls)
    return (
      !match || (field.kind === 'checkbox' ? match.checked !== field.checked : match.value !== field.value)
    )
  })
  const [destinations, map] = useState(() =>
    draft.fields.map((field) => {
      if (differentChoice) return undefined
      const match = matchDraftField(field, controls)
      return match && (match.kind === 'checkbox' ? !match.checked : !match.value) ? match : undefined
    }),
  )
  const destination = (c: DraftControl) =>
    c.container ? c.container + ' · ' + (c.label || 'Field') : c.label
  const counts = new Map<string, number>()
  for (const c of controls) counts.set(destination(c), (counts.get(destination(c)) ?? 0) + 1)
  const labels = new Map(
    controls.map((c, i) => [
      c.id,
      destination(c) && counts.get(destination(c)) === 1
        ? destination(c)
        : (destination(c) || 'Field') + ' · ' + (i + 1),
    ]),
  )
  const transfers = destinations.flatMap((target, i) => (target ? [{ target, field: draft.fields[i] }] : []))
  const duplicate = new Set(transfers.map((t) => t.target.id)).size !== transfers.length
  async function restore() {
    if (!fill || busy || duplicate || !transfers.length) return
    if (!localHistory(space).some((d) => same(d, draft))) {
      inform('This draft changed. Review the latest version first.')
      return
    }
    wait(true)
    try {
      const count = await fill(transfers, draft.reviewed)
      if (count === transfers.length)
        close(count === 1 ? 'Restored one field.' : 'Restored ' + count + ' fields.')
      else
        inform(
          'Restored ' +
            count +
            ' of ' +
            transfers.length +
            ' fields. The form changed or rejected a value. All originals are still here.',
        )
    } catch {
      inform('Could not finish restoring. All original values are still here.')
    } finally {
      wait(false)
    }
  }
  return (
    <>
      {fill && differentChoice && (
        <p>
          A saved choice differs from the open form. Check the record and choose where each value belongs.
        </p>
      )}
      <div className="field-list">
        {draft.fields.map((field, i) => {
          const value = describe(field)
          const options = fill ? controls.filter((c) => acceptsDraftField(field, c)) : []
          const target = destinations[i]
          return (
            <div key={field.key} className="field-row">
              <strong>{field.label || 'Field ' + (i + 1)}</strong>
              <button
                type="button"
                className="btn"
                aria-label={'Copy ' + field.label}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(value)
                    inform('Copied ' + field.label + '.')
                  } catch {
                    inform('Select the value and copy it manually.')
                  }
                }}
              >
                <Clipboard size={14} /> Copy
              </button>
              <pre dir="auto" tabIndex={0}>
                {value || 'Empty'}
              </pre>
              {fill &&
                (options.length ? (
                  <label>
                    Restore to
                    <select
                      aria-label={'Destination for ' + field.label}
                      disabled={busy}
                      value={target?.id ?? ''}
                      onChange={(e) => {
                        const picked = options.find((c) => String(c.id) === e.target.value)
                        map(destinations.map((c, j) => (j === i ? picked : c)))
                      }}
                    >
                      <option value="">Keep in drafts only</option>
                      {options.map((c) => (
                        <option key={c.id} value={c.id}>
                          {labels.get(c.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <small>No compatible field on this screen. You can still copy the value.</small>
                ))}
              {fill && target && (target.kind === 'checkbox' ? target.checked : target.value) && (
                <small>Replaces the current value in {labels.get(target.id)}.</small>
              )}
            </div>
          )
        })}
      </div>
      {fill && (
        <>
          {duplicate && <p role="alert">Choose each destination only once.</p>}
          <footer>
            <small>
              {draft.reviewed
                ? 'This may include action results. Restoring pauses automatic saving in the receiving session.'
                : 'Only selected values go to this app. No buttons or saved actions will run.'}
            </small>
            <button
              className="btn primary"
              disabled={busy || duplicate || !transfers.length}
              onClick={restore}
            >
              {busy ? 'Restoring…' : 'Restore fields'}
            </button>
          </footer>
        </>
      )}
    </>
  )
}
