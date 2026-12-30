import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { WorkspaceDraft } from '../routines/workspaceDrafts'
import { Trash2, PanelsTopLeft, PenLine } from 'lucide-react'
import { useDesign } from '../design/WorkspaceDesign'
import { useDesignerBook } from './designerBook'
import { isDesignerRequest, type DesignerCopy } from './designerStore'
import { readDesignDraft } from './designDraft'
import './designer-drafts.css'

function title(row: DesignerCopy) {
  if (isDesignerRequest(row.kind)) return row.text.trim() || 'Untitled request'
  if (row.kind !== 'design') {
    try {
      const draft = JSON.parse(row.text)
      const name =
        row.kind === 'proposal'
          ? draft?.plan?.routine?.name
          : (draft?.design?.name ?? draft?.code?.design?.name)
      if (row.kind === 'proposal' && Number.isSafeInteger(draft?.target) && typeof name === 'string')
        return 'Restore version ' + draft.target + ' · ' + name
      if (typeof name === 'string' && name.trim()) return name
    } catch {}
    return row.kind === 'proposal' ? 'Routine changes' : 'Unfinished layout'
  }
  const draft = readDesignDraft(row.text)
  const app = draft?.preview?.app
  if (app && typeof app === 'object' && 'name' in app && typeof app.name === 'string') return app.name
  return draft ? 'Unfinished code' : 'Unreadable design'
}

const labels = {
  full: 'Full workspace',
  tools: 'Tools & layout',
  routine: 'Routine',
  design: 'Design',
  layout: 'Layout draft',
  proposal: 'Routine proposal',
}
const actions = { design: 'Open design draft', layout: 'Open layout draft', proposal: 'Open proposal' }
const editorMode = {
  full: 'full',
  design: 'full',
  routine: 'routine',
  proposal: 'routine',
  tools: 'tools',
  layout: 'tools',
}
type Props = {
  mode: 'full' | 'tools' | 'routine'
  draft?: WorkspaceDraft
  onHandled?: () => void
  busy: boolean
  locked: boolean
  select: (full: boolean) => void
}

export function DesignerDrafts({ mode, draft, onHandled, busy, locked, select }: Props) {
  const context = useDesign()!
  const { draftScope, preview } = context.frontend
  const book = useDesignerBook(draftScope)
  const [error, fail] = useState('')
  const [confirm, ask] = useState<DesignerCopy>()
  const shelf = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!draft) void book.refresh()
    window.addEventListener('focus', book.refresh)
    return () => window.removeEventListener('focus', book.refresh)
  }, [book, draft])
  const failed = book.editors.filter((slot) => slot.failed)
  const active = book.editors.filter((s) => editorMode[s.kind] === mode)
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
  function access(row: DesignerCopy) {
    const slot = book.slot(row.kind)
    const current = slot.saved?.id === row.id
    const full = editorMode[row.kind] === 'full'
    const blocked =
      busy ||
      !!slot.saving ||
      !!slot.failed ||
      (!current && book.stale(slot)) ||
      (full !== (mode === 'full') && (locked || !!context.preview || !!preview)) ||
      (!current && !isDesignerRequest(row.kind) && !!slot.text) ||
      (!current && row.kind === 'design' && !!preview) ||
      (!current && row.kind === 'layout' && (!!context.preview || locked))
    return { current, full, blocked }
  }
  function open(row: DesignerCopy) {
    const { current, full, blocked } = access(row)
    if (blocked || (!current && !book.open(row))) return false
    ask(undefined)
    fail('')
    select(full)
    return true
  }
  const finish = useEffectEvent((request: WorkspaceDraft, version: number) => {
    if (request !== draft || request.kind === 'entry') return
    onHandled?.()
    const row = book.copies.find(
      (item) => item.id === request.copyId && item.kind === request.kind && item.updated === request.updated,
    )
    if (!row || book.unavailable) {
      fail(
        book.unavailable
          ? 'Couldn’t check this draft. Try opening it again.'
          : 'This draft changed or was removed. Check the latest copies.',
      )
      return
    }
    const slot = book.slot(row.kind)
    if (version !== slot.version || book.stale(slot) || !open(row)) {
      expand(true)
      fail(
        row.kind === 'proposal' && slot.text && !book.stale(slot)
          ? 'Set aside the open proposal before opening another.'
          : 'Your current work is still open. Finish the edit or preview before opening this draft.',
      )
      return
    }
    // The destination can be mounted already, so autofocus may not run again.
    if (isDesignerRequest(row.kind)) {
      requestAnimationFrame(() => {
        const builder = shelf.current?.closest('.desk-builder')
        const editor = builder?.querySelector<HTMLTextAreaElement>(
          row.kind === 'routine' ? '.change-routine textarea' : '.layout-request textarea',
        )
        if (editor?.getClientRects().length && !document.querySelector('dialog[open]')) editor.focus()
      })
    }
  })
  useEffect(() => {
    if (!draft || draft.space !== draftScope || draft.kind === 'entry') return
    const version = book.slot(draft.kind).version
    let cancelled = false
    void book.refresh().then(() => {
      if (!cancelled) finish(draft, version)
    })
    return () => {
      cancelled = true
    }
  }, [book, draft, draftScope])
  function render(row: DesignerCopy) {
    const { current, blocked } = access(row)
    const name = title(row)
    return (
      <div className="designer-copy" key={row.id}>
        {!isDesignerRequest(row.kind) ? <PanelsTopLeft size={16} /> : <PenLine size={16} />}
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
                if (!open(row)) fail('Finish saving your current edits before opening another copy.')
              }}
            >
              {isDesignerRequest(row.kind) ? 'Reopen request' : actions[row.kind]}
            </button>
          </>
        )}
      </div>
    )
  }
  if (!failed.length && !saving && !saved && !copies.length && !error && !book.unavailable) return null
  return (
    <section ref={shelf} aria-label="Saved designer drafts" className="designer-drafts">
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
