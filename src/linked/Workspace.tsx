import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Columns3, CalendarDays, LayoutList, Undo2 } from 'lucide-react'
import type { Account } from '../types'
import { applyChanges, loadProject, undoInfo, undoLast } from './store'
import { editPrefix, type Edit } from './edits'
import { drafts } from './recordDraft'
import { kinds, type Change, type Project, type View } from './model'
import Conversation from './Conversation'
import Records from './Records'
import RecordEditor from './RecordEditor'

const icons = { list: LayoutList, timeline: CalendarDays, board: Columns3 }
const all: View = { name: 'All records', kinds: [...kinds], layout: 'list' }
type Props = { initial: Project; label: string; accounts?: Account[]; close: () => void }
type Undo = Awaited<ReturnType<typeof undoInfo>>

export default function Workspace({ initial, label, accounts, close }: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const cancelUndo = useRef<HTMLButtonElement>(null)
  const [project, setProject] = useState(initial)
  const [tab, select] = useState('')
  const [opened, open] = useState<{ id: string; draft?: Edit }>()
  const [edits, setEdits] = useState<Edit[]>([])
  const [dirtyIds, setDirty] = useState<string[]>([])
  const reading = useRef(0)
  const [unavailable, warn] = useState('')
  const [notice, report] = useState('')
  const [error, fail] = useState('')
  const [undo, setUndo] = useState<Undo>()
  const [review, reviewUndo] = useState<Project>()
  const [busy, wait] = useState(false)
  const notify = useRef<BroadcastChannel | null>(null)
  const id = project.id
  const names = new Set(project.views.map((v) => v.name.trim().toLowerCase()))
  let fallback = all.name
  for (let n = 2; names.has(fallback.toLowerCase()); n++) fallback = all.name + ' ' + n
  const views = project.views.some((v) => v.kinds.length === kinds.length)
    ? project.views
    : [{ ...all, name: fallback }, ...project.views]
  const active = views.find((v) => v.name === tab) ?? views[0]
  const item = project.items.find((i) => i.id === opened?.id)
  const unfinished = edits.filter((edit) => edit.item === item?.id)
  function draftButton(edit: Edit, resume = false) {
    const label = resume ? 'Resume draft' : edit.values.title.trim() || 'Untitled'
    return (
      <button key={edit.key} onClick={() => open({ id: edit.item, draft: edit })}>
        {label} ·{' '}
        <time>
          {new Date(edit.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })}
        </time>
        {edits.length > 1 && ` · #${edits.indexOf(edit) + 1}`}
      </button>
    )
  }
  async function readDrafts() {
    const request = ++reading.current
    try {
      const result = await drafts(id)
      if (request !== reading.current) return
      setEdits(result.edits)
      setDirty(result.dirty)
      warn(result.cleanupFailed ? 'An older copy could not be removed from this device.' : '')
    } catch {
      if (request === reading.current)
        warn('Local drafts are unavailable. Copy any unfinished text before closing.')
    }
  }
  function draftsChanged() {
    notify.current?.postMessage('drafts:' + id)
    void readDrafts()
  }
  async function latest() {
    const next = await loadProject(id)
    setProject((old) => (old.revision < next.revision ? next : old))
    return next
  }
  function refresh() {
    readDrafts()
    void latest().catch(() => fail('Could not refresh the saved workspace.'))
  }
  useLayoutEffect(() => {
    const el = box.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    refresh()
    function changed(event: StorageEvent) {
      if (!event.key || event.key.startsWith(editPrefix + id + ':')) readDrafts()
    }
    const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relay:linked') : null
    notify.current = channel
    channel?.postMessage(id)
    channel?.addEventListener('message', ({ data }) => {
      if (data === 'drafts:' + id) void readDrafts()
      else if (data === id) refresh()
    })
    window.addEventListener('storage', changed)
    window.addEventListener('focus', refresh)
    return () => {
      channel?.close()
      notify.current = null
      window.removeEventListener('storage', changed)
      window.removeEventListener('focus', refresh)
    }
  }, [id])
  useEffect(() => {
    let ignore = false
    setUndo(undefined)
    if (review && review !== project) {
      report('')
      fail('The workspace changed after you opened Undo. Review the latest change before undoing it.')
    }
    reviewUndo(undefined)
    void undoInfo(project).then(
      (result) => {
        if (!ignore) setUndo(result)
      },
      () => {
        if (!ignore) fail('Could not check available undo.')
      },
    )
    return () => {
      ignore = true
    }
  }, [project])
  useLayoutEffect(() => {
    if (review && review === project) {
      cancelUndo.current?.focus()
      cancelUndo.current?.closest('.lk-undo')?.scrollIntoView({ block: 'nearest' })
    }
  }, [review, project])
  async function latestDirty() {
    try {
      return (await drafts(id)).dirty
    } catch {
      throw Error('Cannot check for unfinished work. Restore local storage before applying changes.')
    }
  }
  async function change(operation: () => Promise<Project>, message: string) {
    if (busy) throw Error('Wait for the current save to finish.')
    wait(true)
    fail('')
    report('')
    try {
      const next = await operation()
      reviewUndo(undefined)
      setProject((prev) => (prev.revision > next.revision ? prev : next))
      notify.current?.postMessage(id)
      report(message)
    } catch (e) {
      refresh()
      throw e
    } finally {
      wait(false)
    }
  }
  async function approve(base: Project, changes: Change[], nextViews?: View[]) {
    await change(async () => {
      const pending = await latestDirty()
      if (changes.some((c) => pending.includes(c.id)))
        throw Error('An affected record has an unfinished edit. Review it first.')
      return applyChanges(base, changes, nextViews)
    }, 'Selected changes applied.')
    if (nextViews?.length) select(nextViews[0].name)
  }
  function reveal(id: string) {
    open({ id })
  }
  return createPortal(
    <dialog
      className="linked-workspace"
      ref={box}
      aria-label={label}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy && !opened) close()
      }}
    >
      <div className="lk-top">
        <button className="btn" disabled={busy} onClick={close}>
          <ArrowLeft size={15} />
          Today
        </button>
        <h1>{label}</h1>
        <span>{project.items.length} records</span>
        <button
          ref={undoButton}
          className="btn"
          disabled={!undo || busy}
          onClick={() => {
            fail('')
            report('')
            reviewUndo(project)
          }}
        >
          <Undo2 size={15} /> Undo last change
        </button>
      </div>
      <div className="lk-body">
        <section className="lk-canvas" aria-label="Workspace records">
          <nav aria-label="Views">
            {views.map((v) => {
              const Icon = icons[v.layout]
              return (
                <button key={v.name} aria-pressed={v === active} onClick={() => select(v.name)}>
                  <Icon size={16} />
                  {v.name}
                </button>
              )
            })}
          </nav>
          {(unavailable || error || notice) && (
            <div className="lk-feedback">
              {unavailable && (
                <p role="alert">
                  {unavailable}{' '}
                  <button className="btn" onClick={() => void readDrafts()}>
                    Retry drafts
                  </button>
                </p>
              )}
              {error && <p role="alert">{error}</p>}
              {!error && notice && <p role="status">{notice}</p>}
            </div>
          )}
          {review === project && undo && (
            <div className="lk-undo">
              <strong>Undo these changes?</strong>
              <p>
                {[
                  ...project.items.filter((r) => undo.ids.includes(r.id)).map((r) => r.title),
                  ...(undo.views ? ['Workspace views'] : []),
                ].join(' · ')}
              </p>
              <div className="lk-row">
                <button
                  ref={cancelUndo}
                  className="btn"
                  disabled={busy}
                  onClick={() => {
                    reviewUndo(undefined)
                    undoButton.current?.focus()
                  }}
                >
                  Cancel
                </button>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void change(
                      async () => undoLast(review, await latestDirty()),
                      'Last change undone.',
                    ).catch((e) => fail(e.message))
                  }
                >
                  Confirm undo
                </button>
              </div>
            </div>
          )}
          {edits.length > 0 && (
            <div className="lk-edits">
              <strong>Unfinished</strong>
              {edits.map((edit) => draftButton(edit))}
            </div>
          )}
          <Records items={project.items} view={active} open={reveal} dirtyIds={dirtyIds} />
        </section>
        <div className="lk-aside">
          <Conversation
            project={project}
            latest={latest}
            accounts={accounts}
            dirtyIds={dirtyIds}
            reveal={reveal}
            approve={approve}
          />
        </div>
      </div>
      {item && (
        <RecordEditor
          key={opened?.draft?.key ?? item.id}
          project={project}
          item={item}
          draft={opened?.draft}
          resumeDrafts={unfinished.length > 0 && unfinished.map((edit) => draftButton(edit, true))}
          view={active}
          update={draftsChanged}
          reveal={reveal}
          close={() => open(undefined)}
          save={(patch) => change(() => applyChanges(project, [patch]), 'Record saved.')}
        />
      )}
    </dialog>,
    document.body,
  )
}
