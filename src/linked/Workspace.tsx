import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, Columns3, CalendarDays, LayoutList, Undo2 } from 'lucide-react'
import type { Account } from '../types'
import { completed } from '../memory/completed'
import { displayId } from '../records'
import { applyChanges, loadProject, undoInfo, undoLast, undoPreview } from './store'
import { editPrefix, fieldKeys, type Edit } from './edits'
import { drafts } from './recordDraft'
import { kinds, type Change, type Citation, type Project, type View } from './model'
import FieldComparison from './FieldComparison'
import { recordLabels } from './recordLabels'
import { fieldLabels } from './request'
import Conversation from './Conversation'
import Records from './Records'
import RecordEditor from './RecordEditor'

const icons = { list: LayoutList, timeline: CalendarDays, board: Columns3 }
const all: View = { name: 'All records', kinds: [...kinds], layout: 'list' }
type Props = {
  initial: Project
  initialRecordId?: string
  backLabel?: string
  label: string
  accounts?: Account[]
  close: () => void
}
type Undo = Awaited<ReturnType<typeof undoInfo>>
type Preview = NonNullable<Awaited<ReturnType<typeof undoPreview>>>

function UndoField({ name, current, restore }: { name: string; current: string; restore: string }) {
  return (
    <div>
      <dt>{name}</dt>
      <FieldComparison before={current} after={restore} undo />
    </div>
  )
}

function viewSummary(views: View[]) {
  return views
    .map(({ name, layout, kinds, labels }) => {
      const overrides = fieldKeys.flatMap((key) =>
        labels?.[key] ? [fieldLabels[key] + ' → ' + labels[key]] : [],
      )
      return [name, layout, kinds.join(', '), ...overrides].join(' · ')
    })
    .join('\n')
}

function UndoDetails({ project, preview }: { project: Project; preview: Preview }) {
  const patches = new Map(preview.changes.map(({ id, patch }) => [id, patch]))
  const reference = displayId(project.items.map((item) => item.id))
  const labels = recordLabels(project.items)
  // A rename may create a collision in either direction. Qualify each
  // title against the complete workspace on its own side of the reversal.
  const restored = recordLabels(project.items.map((item) => ({ ...item, ...patches.get(item.id) })))
  return (
    <div className="lk-undo-details" role="region" aria-label="Changes to undo" tabIndex={0}>
      {project.items.map((item) => {
        const patch = patches.get(item.id)
        if (!patch) return null
        return (
          <section key={item.id}>
            <h3>
              <bdi>{labels.get(item.id) ?? item.title}</bdi> <small>#{reference(item.id)}</small>
            </h3>
            {patch.title && restored.has(item.id) && (
              <p>
                Restores <bdi>{restored.get(item.id)}</bdi>
              </p>
            )}
            <dl className="linked-field-changes">
              {fieldKeys.map((key) => {
                const value = patch[key]
                if (value === undefined) return null
                return (
                  <UndoField
                    key={key}
                    name={key === 'body' ? 'Notes' : fieldLabels[key]}
                    current={item[key]}
                    restore={value}
                  />
                )
              })}
            </dl>
          </section>
        )
      })}
      {preview.views && (
        <dl className="linked-field-changes">
          <UndoField
            name="Workspace views"
            current={viewSummary(project.views)}
            restore={viewSummary(preview.views)}
          />
        </dl>
      )}
    </div>
  )
}

export default function Workspace({
  initial,
  initialRecordId,
  label,
  accounts,
  backLabel = 'Today',
  close,
}: Props) {
  const box = useRef<HTMLDialogElement>(null)
  const undoButton = useRef<HTMLButtonElement>(null)
  const cancelUndo = useRef<HTMLButtonElement>(null)
  const [project, setProject] = useState(initial)
  const [tab, select] = useState('')
  const [opened, open] = useState<{ id: string; draft?: Edit; citation?: Citation }>()
  const [edits, setEdits] = useState<Edit[]>([])
  const [dirtyIds, setDirty] = useState<string[]>([])
  const reading = useRef(0)
  const [unavailable, warn] = useState('')
  const [receipt, report] = useState<{ revision: number; message: string }>()
  const notice = receipt?.revision === project.revision ? receipt.message : ''
  const [error, fail] = useState('')
  const [undo, setUndo] = useState<Undo>()
  const [review, reviewUndo] = useState<Preview>()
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
  const draftTargets = useMemo(() => {
    const labels = recordLabels(project.items)
    return new Map(project.items.map(({ id, title }) => [id, { title, label: labels.get(id) ?? title }]))
  }, [project.items])
  const copies = new Map<string, number>()
  for (const edit of edits) copies.set(edit.item, (copies.get(edit.item) ?? 0) + 1)
  // Branches of one record can share both the title and the displayed second.
  // Use the immutable snapshot reference, never its position in recency order.
  const snapshot = (edit: Edit) => edit.key.slice(edit.key.lastIndexOf(':') + 1)
  const reference = displayId(edits.map(snapshot))
  function draftButton(edit: Edit, resume = false) {
    const target = draftTargets.get(edit.item)
    const title = edit.values.title.trim() || 'Untitled'
    const blocksUndo = review?.changes.some(({ id }) => id === edit.item)
    return (
      <button key={edit.key} onClick={() => open({ id: edit.item, draft: edit })}>
        {resume && 'Resume draft · '}
        <bdi>{target?.label ?? title}</bdi>
        {target && title !== target.title && (
          <>
            {' '}
            → <bdi>{title}</bdi>
          </>
        )}
        {(copies.get(edit.item) ?? 0) > 1 && ` · #${reference(snapshot(edit))}`} ·{' '}
        <time>
          {new Date(edit.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'medium' })}
        </time>
        {blocksUndo && <strong> · Blocks undo</strong>}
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
    if (initialRecordId && initial.items.some((item) => item.id === initialRecordId))
      open({ id: initialRecordId })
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
    if (!review) return
    if (review.revision !== project.revision) {
      reviewUndo(undefined)
      report(undefined)
      fail('The workspace changed after you opened Undo. Review the latest change before undoing it.')
      return
    }
    cancelUndo.current?.focus()
    cancelUndo.current?.closest('.lk-undo')?.scrollIntoView({ block: 'nearest' })
  }, [review, project])
  async function openUndo() {
    wait(true)
    fail('')
    report(undefined)
    try {
      const preview = await undoPreview(project)
      if (preview) reviewUndo(preview)
      else {
        refresh()
        fail('The workspace changed. Review the latest change before undoing it.')
      }
    } catch {
      fail('Could not load the changes to undo. Try again.')
    } finally {
      wait(false)
    }
  }
  function cancelReview() {
    reviewUndo(undefined)
    undoButton.current?.focus()
  }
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
    report(undefined)
    try {
      const next = await operation()
      reviewUndo(undefined)
      setProject((prev) => (prev.revision > next.revision ? prev : next))
      notify.current?.postMessage(id)
      report({ revision: next.revision, message })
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
    void completed(
      'today',
      'linked',
      base.revision + 1,
      changes.length ? ['compare', 'review', 'revise', 'save'] : ['review', 'group', 'save'],
    )
    if (nextViews?.length) select(nextViews[0].name)
  }
  function reveal(id: string, citation?: Citation) {
    open({ id, citation })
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
        if (busy || opened) return
        if (review) cancelReview()
        else close()
      }}
    >
      <div className="lk-top">
        <button className="btn" disabled={busy} onClick={close}>
          <ArrowLeft size={15} />
          {backLabel}
        </button>
        <h1>{label}</h1>
        <span>{project.items.length} records</span>
        <button ref={undoButton} className="btn" disabled={!undo || busy} onClick={openUndo}>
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
          {review?.revision === project.revision && (
            <div className="lk-undo">
              <strong>Undo these changes?</strong>
              <UndoDetails project={project} preview={review} />
              <div className="lk-row">
                <button ref={cancelUndo} className="btn" disabled={busy} onClick={cancelReview}>
                  Cancel
                </button>
                <button
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    void change(
                      async () => undoLast(project, await latestDirty()),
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
          citation={opened?.citation}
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
