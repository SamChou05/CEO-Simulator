import { useLayoutEffect, useRef, useState } from 'react'
import { PanelsTopLeft, X } from 'lucide-react'
import { panes, validLayout } from './layout'
import type { Layout, Project } from './model'
import './arrangements.css'

type Props = { layout: Layout; restore: (next: Layout) => Promise<void> }
type RecordRef = { id: string; raw: string }
type Entry = RecordRef & { name: string; count: number }
type Shelf = { entries: Entry[]; unreadable: number }
type Change = { save: string } | { remove: RecordRef }

const maxCount = 12
const maxSize = 16_384
const maxName = 48
const changed = 'This layout changed. Refresh the list and choose a layout again.'
const unavailable = 'Could not read saved layouts. Check local storage and try again.'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const validName = (name: unknown): name is string =>
  typeof name === 'string' &&
  !!name &&
  name.length <= maxName &&
  name.trim() === name &&
  !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(name)
const owner = (layout: Layout) => layout.projects.find((project) => project.id === layout.current)!

// Only geometry, tab IDs and the user-supplied layout name belong in storage.
function encode({ root, focus, maximized, parked }: Project, name: string) {
  return JSON.stringify({ name, root, focus, maximized, parked }, (key, value) =>
    key === 'tabs' || key === 'parked' ? value.map(({ id }: { id: string }) => id) : value,
  )
}

function decode(layout: Layout, raw: string) {
  if (typeof raw !== 'string' || raw.length > maxSize) throw Error()
  const current = owner(layout)
  const tabs = [...panes(current.root).flatMap((pane) => pane.tabs), ...current.parked]
  const unused = new Map(tabs.map((tab) => [tab.id, tab]))
  const { name, root, focus, maximized, parked } = JSON.parse(raw, (key, value) => {
    if (key !== 'tabs' && key !== 'parked') return value
    if (!Array.isArray(value) || value.length > tabs.length) throw Error()
    return value.map((id) => {
      const tab = unused.get(id)
      if (!tab) throw Error()
      unused.delete(id)
      return tab
    })
  })
  const project: Project = { id: current.id, name: current.name, root, focus, parked }
  if (maximized !== undefined) project.maximized = maximized
  if (!validName(name) || encode(project, name) !== raw) throw Error()
  // Extra tabs are recoverable, including any that were already closed.
  project.parked = [...project.parked, ...unused.values()]
  const next = { ...layout, projects: layout.projects.map((p) => (p === current ? project : p)) }
  if (!validLayout(next, layout.space)) throw Error()
  return { name, count: panes(project.root).length, next }
}

function openShelf(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('relay-pane-arrangements', 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(Error('Layout storage is busy. Close other Relay windows and try again.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore('snapshots')
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      if (blocked) db.close()
      else {
        db.onversionchange = () => db.close()
        resolve(db)
      }
    }
  })
}

// Serialize the count and unique-name checks with the immutable insert. An
// older window can only remove the exact record it reviewed.
async function shelf(layout: Layout, change?: Change): Promise<Shelf> {
  const db = await openShelf()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('snapshots', change ? 'readwrite' : 'readonly', { durability: 'strict' })
      const store = tx.objectStore('snapshots')
      const prefix = [layout.space, layout.current]
      const scan = store.openCursor(IDBKeyRange.bound(prefix, [...prefix, []]))
      const entries: Entry[] = []
      let unreadable = 0
      let failure: unknown
      tx.onabort = () => reject(failure ?? tx.error)
      tx.oncomplete = () => {
        entries.sort((a, b) => a.name.localeCompare(b.name))
        resolve({ entries, unreadable })
      }
      scan.onsuccess = () => {
        try {
          const cursor = scan.result
          const total = entries.length + unreadable
          if (cursor) {
            if (total >= maxCount) throw Error('Too many layouts in local storage.')
            const key = cursor.key
            try {
              if (!Array.isArray(key) || key.length !== 3 || typeof key[2] !== 'string' || !uuid.test(key[2]))
                throw Error()
              const raw = cursor.value
              const { name, count } = decode(layout, raw)
              entries.push({ id: key[2], name, count, raw })
            } catch {
              unreadable++
            }
            cursor.continue()
            return
          }
          if (!change) return
          if ('remove' in change) {
            const index = entries.findIndex(
              (entry) => entry.id === change.remove.id && entry.raw === change.remove.raw,
            )
            if (index < 0) throw Error(changed)
            store.delete([...prefix, change.remove.id])
            entries.splice(index, 1)
            return
          }
          if (total >= maxCount) throw Error('Delete a saved layout to make room for another.')
          const name = change.save
          if (!validName(name)) throw Error('Choose a plain text name up to 48 characters.')
          if (entries.some((entry) => entry.name.toLowerCase() === name.toLowerCase()))
            throw Error('Choose a different layout name.')
          const raw = encode(owner(layout), name)
          const { count } = decode(layout, raw)
          const id = crypto.randomUUID()
          store.add(raw, [...prefix, id])
          entries.push({ id, name, count, raw })
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
    })
  } finally {
    db.close()
  }
}

type Draft = { name: string; reviewed: string }

function LayoutDialog({
  layout,
  restore,
  close,
  draft,
  remember,
}: Props & { close: () => void; draft?: Draft; remember: (draft?: Draft) => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const failure = useRef<HTMLParagraphElement>(null)
  const refreshed = useRef(false)
  const name = draft?.name ?? ''
  const [saved, setSaved] = useState<Shelf>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [deleting, setDeleting] = useState('')
  // A broadcast can replace the arrangement behind this dialog. Compare
  // just what Save captures so renames and text edits remain live.
  const arrangement = encode(owner(layout), '')
  const [reviewed, setReviewed] = useState(draft?.reviewed ?? arrangement)
  const moved = reviewed !== arrangement
  const warning =
    moved && !busy ? 'The pane arrangement changed. Refresh layouts before saving or restoring.' : ''
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    dialog.querySelector('input')?.focus()
    return () => dialog.close()
  }, [])
  useLayoutEffect(() => {
    let active = true
    void shelf(layout).then(
      (result) => {
        if (active) setSaved(result)
      },
      () => {
        if (active) setError(unavailable)
      },
    )
    return () => {
      active = false
    }
  }, [layout])

  useLayoutEffect(() => {
    if (busy) return
    if (refreshed.current) {
      refreshed.current = false
      box.current?.querySelector('input')?.focus()
    }
    // Busy buttons lose focus and the failed row may be far below the message.
    if (error || warning) {
      if (error || document.activeElement !== box.current?.querySelector('input'))
        failure.current?.focus({ preventScroll: true })
      failure.current?.scrollIntoView({ block: 'center' })
    }
  }, [error, warning, busy, saved])

  async function run(action: Change | { open: Entry } | 'refresh') {
    if (busy || (moved && action !== 'refresh' && !('remove' in action))) return
    setBusy(true)
    setError('')
    try {
      if (action === 'refresh') {
        const fresh = await shelf(layout)
        refreshed.current = true
        setReviewed(arrangement)
        if (name) remember({ name, reviewed: arrangement })
        setDeleting('')
        setSaved(fresh)
      } else if ('open' in action) {
        const fresh = await shelf(layout)
        const match = fresh.entries.find(
          (entry) => entry.id === action.open.id && entry.raw === action.open.raw,
        )
        if (!match) throw Error(changed)
        await restore(decode(layout, match.raw).next)
        close()
      } else {
        setSaved(await shelf(layout, action))
        if ('save' in action) remember()
        setDeleting('')
      }
    } catch (cause) {
      setError(
        action === 'refresh'
          ? unavailable
          : cause instanceof Error && !(cause instanceof DOMException) && cause.message
            ? cause.message
            : 'Could not access local layout storage. Check available space and try again.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog
      ref={box}
      className="pane-arrangements"
      aria-label="Layouts"
      onCancel={(event) => {
        event.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2>Layouts</h2>
        <button className="btn" type="button" aria-label="Close layouts" disabled={busy} onClick={close}>
          <X size={16} />
        </button>
      </header>
      <p>
        Save up to {maxCount} layouts for <strong>{owner(layout).name}</strong> on this device. Restoring
        changes pane positions and tab order. Newer tabs move to Closed tabs.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void run({ save: name.trim() })
        }}
      >
        <label>
          Layout name
          <input
            required
            maxLength={maxName}
            value={name}
            disabled={busy}
            onChange={(event) => remember({ name: event.target.value, reviewed })}
          />
        </label>
        <button type="submit" className="btn primary" disabled={busy || moved || !name.trim() || !saved}>
          Save layout
        </button>
      </form>
      {(error || warning) && (
        <p ref={failure} role="alert" tabIndex={-1}>
          {[warning, error].filter(Boolean).join(' ')}
        </p>
      )}
      {(warning || error === changed || error === unavailable) && (
        <button type="button" className="btn" disabled={busy} onClick={() => void run('refresh')}>
          Refresh layouts
        </button>
      )}
      {!!saved?.unreadable && <p role="alert">Some layouts couldn’t be read. They remain on this device.</p>}
      {!saved && !error && <p role="status">Loading layouts…</p>}
      {saved && !saved.entries.length && !saved.unreadable && <p>No saved layouts yet.</p>}
      {!!saved?.entries.length && (
        <ul aria-label="Saved layouts">
          {saved.entries.map((entry) => (
            <li key={entry.id}>
              <span>
                <strong>{entry.name}</strong>
                <small>
                  {entry.count} {entry.count === 1 ? 'pane' : 'panes'}
                </small>
              </span>
              {deleting === entry.id ? (
                <>
                  <button className="btn" disabled={busy} onClick={() => setDeleting('')}>
                    Cancel
                  </button>
                  <button className="btn" disabled={busy} onClick={() => void run({ remove: entry })}>
                    Delete layout
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="btn"
                    disabled={busy || moved}
                    aria-label={'Restore ' + entry.name}
                    onClick={() => void run({ open: entry })}
                  >
                    Restore
                  </button>
                  <button
                    className="btn"
                    disabled={busy}
                    aria-label={'Delete ' + entry.name}
                    onClick={() => setDeleting(entry.id)}
                  >
                    Delete
                  </button>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </dialog>
  )
}

export default function Arrangements(props: Props) {
  const [open, setOpen] = useState('')
  const scope = props.layout.space + ':' + props.layout.current
  // A peer can switch the active project mid-keystroke. Keep unfinished
  // names in this window only and bind each to the original arrangement.
  const [drafts, setDrafts] = useState<Record<string, Draft | undefined>>({})
  const remember = (draft?: Draft) => setDrafts((prior) => ({ ...prior, [scope]: draft }))
  useLayoutEffect(() => setOpen(''), [scope])
  return (
    <>
      <button type="button" className="btn" aria-haspopup="dialog" onClick={() => setOpen(scope)}>
        <PanelsTopLeft size={15} aria-hidden="true" />
        Layouts
      </button>
      {open === scope && (
        <LayoutDialog
          {...props}
          draft={drafts[scope]}
          remember={remember}
          close={() => {
            remember()
            setOpen((active) => (active === scope ? '' : active))
          }}
        />
      )}
    </>
  )
}
