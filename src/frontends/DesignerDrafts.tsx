import { useEffect, useState } from 'react'
import { Trash2, PanelsTopLeft, PenLine } from 'lucide-react'
import { useDesign } from '../design/WorkspaceDesign'
import { useDesignerBook } from './designerBook'
import type { DesignerCopy } from './designerStore'
import { readDesignDraft } from './designDraft'
import './designer-drafts.css'

function title(row: DesignerCopy) {
  if (row.kind !== 'design') return row.text.trim() || 'Untitled request'
  const draft = readDesignDraft(row.text)
  const app = draft?.preview?.app
  if (app && typeof app === 'object' && 'name' in app && typeof app.name === 'string') return app.name
  return draft ? 'Unfinished code' : 'Unreadable design'
}

const labels = { full: 'Full workspace', tools: 'Tools & layout', routine: 'Routine', design: 'Design' }
type Props = {
  mode: 'full' | 'tools' | 'routine'
  busy: boolean
  locked: boolean
  select: (full: boolean) => void
}

export function DesignerDrafts({ mode, busy, locked, select }: Props) {
  const context = useDesign()!
  const { draftScope, preview } = context.frontend
  const book = useDesignerBook(draftScope)
  const [error, fail] = useState('')
  const [confirm, ask] = useState<DesignerCopy>()
  useEffect(() => {
    void book.refresh()
    window.addEventListener('focus', book.refresh)
    return () => window.removeEventListener('focus', book.refresh)
  }, [book])
  const failed = book.editors.filter((slot) => slot.failed)
  const active = book.editors.filter((s) => s.kind === mode || (s.kind === 'design' && mode === 'full'))
  const stale = active.filter((s) => book.stale(s))
  const saving = active.some((s) => s.saving)
  const saved = active.some((s) => s.saved)
  const copies = book.copies.filter((row) => !active.some((slot) => slot.saved?.id === row.id))
  const [more, expand] = useState(false)
  async function remove(row: DesignerCopy) {
    ask(undefined)
    fail('')
    try {
      if (!(await book.discard(row))) fail('That copy changed. Check the latest drafts before removing it.')
    } catch {
      fail('Could not remove that copy. Try again.')
    }
  }
  function render(row: DesignerCopy) {
    const slot = book.slot(row.kind)
    const current = slot.saved?.id === row.id
    const full = row.kind === 'full' || row.kind === 'design'
    const blocked =
      busy ||
      !!slot.saving ||
      !!slot.failed ||
      (!current && book.stale(slot)) ||
      (full !== (mode === 'full') && (locked || !!context.preview || !!preview)) ||
      (row.kind === 'design' && !current && (!!slot.text || !!preview))
    const name = title(row)
    return (
      <div className="designer-copy" key={row.id}>
        {row.kind === 'design' ? <PanelsTopLeft size={16} /> : <PenLine size={16} />}
        <div>
          <strong title={name}>{name}</strong>
          <span>
            {labels[row.kind]} ·{' '}
            {new Date(row.updated).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          </span>
        </div>
        {confirm?.id === row.id ? (
          <>
            <button type="button" className="link" onClick={() => ask(undefined)}>
              Cancel
            </button>
            <button type="button" className="btn" onClick={() => void remove(confirm)}>
              Discard copy
            </button>
          </>
        ) : (
          <>
            {!current && (
              <button
                className="icon-btn"
                aria-label="Discard…"
                title="Discard this copy"
                type="button"
                onClick={() => ask(row)}
              >
                <Trash2 size={15} />
              </button>
            )}
            <button
              className="btn"
              type="button"
              disabled={blocked}
              onClick={() => {
                fail('')
                if (current || book.open(row)) select(full)
                else fail('Finish saving your current edits before opening another copy.')
              }}
            >
              {row.kind === 'design' ? 'Open design draft' : 'Reopen request'}
            </button>
          </>
        )}
      </div>
    )
  }
  if (!failed.length && !saving && !saved && !copies.length && !error && !book.unavailable) return null
  return (
    <section aria-label="Saved designer drafts" className="designer-drafts">
      {book.unavailable && (
        <div role="alert">
          Couldn’t load saved drafts.{' '}
          <button type="button" className="link" onClick={book.refresh}>
            Retry
          </button>
        </div>
      )}
      {error && <div role="alert">{error}</div>}
      {failed.length ? (
        <div role="alert">
          Couldn’t save designer changes. Keep this window open.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              for (const s of failed) void book.write(s.kind, s.text, s.paused)
            }}
          >
            Retry save
          </button>
        </div>
      ) : stale.length ? (
        <div role="status">
          Another window changed or removed this draft.{' '}
          <button
            className="link"
            type="button"
            onClick={() => stale.forEach((slot) => book.keepSeparate(slot))}
          >
            Save separate copy
          </button>
        </div>
      ) : saving || saved ? (
        <span role="status">{saving ? 'Saving…' : 'Saved on this device'}</span>
      ) : null}
      {active.some((s) => s.forked) && (
        <span>Another window changed this draft. Your edits are in a separate copy.</span>
      )}
      {copies.length > 0 && <strong className="designer-title">Continue working</strong>}
      {(more ? copies : copies.slice(0, 3)).map(render)}
      {copies.length > 3 && (
        <button type="button" className="link" onClick={() => expand(!more)}>
          {more ? 'Show fewer drafts' : 'Show all drafts (' + copies.length + ')'}
        </button>
      )}
    </section>
  )
}
