import { useMemo, useRef, useState } from 'react'
import { ArrowRight, Bookmark, Copy, Download, Pencil, Plus, Trash2, Upload, Users, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import { useLocalText } from '../localDrafts'
import type { DetailProps } from '../types'
import { Editor, type Draft } from './Editor'
import { MemberSummary } from './Member'
import { Preview } from './Preview'
import { PresetTransfer } from './PresetTransfer'
import { commitLibrary } from './library.mjs'
import { captureRoster } from './capture'
import { unique, uniqueById } from '../records'
import { presetKey, previewScope } from './quickPresets'
import { emptyRole, readPresets, starters, uniqueName, type Preset } from './presets.mjs'
import { TeamRules } from './TeamRules'
import '../details.css'
import './teams.css'

const sections = [
  ['team', 'Team templates'],
  ['role', 'Role presets'],
] as const

function Library({
  items,
  selected,
  choose,
}: {
  items: Preset[]
  selected: Preset
  choose: (id: string) => void
}) {
  return (
    <aside className="rt-side" aria-label="Preset library">
      <div className="rt-wide rd-stack">
        {sections.map(([kind, label]) => (
          <div key={kind} className="rd-stack rd-tight">
            <div className="rt-label">{label}</div>
            {items
              .filter((item) => item.kind === kind)
              .map((item) => (
                <button
                  key={item.id}
                  className="rt-choice"
                  title={item.name}
                  aria-pressed={selected.id === item.id}
                  onClick={() => choose(item.id)}
                >
                  {kind === 'team' ? <Users size={17} /> : <Avatar skin={item.members[0].skin} size={23} />}
                  <span className="rd-ellipsis rd-fill">{item.name}</span>
                  {kind === 'team' && <span className="rd-muted">{item.members.length}</span>}
                </button>
              ))}
          </div>
        ))}
      </div>
      <select
        className="rt-narrow"
        aria-label="Choose preset"
        value={selected.id}
        onChange={(e) => choose(e.target.value)}
      >
        {sections.map(([kind, label]) => (
          <optgroup key={kind} label={label}>
            {items
              .filter((item) => item.kind === kind)
              .map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
          </optgroup>
        ))}
      </select>
    </aside>
  )
}

function TeamLibrary(props: DetailProps) {
  const { p, snapshot, panel, close } = props
  const key = presetKey(p)
  const store = useLocalText(key)
  const writing = useRef(false)
  const [writeError, setWriteError] = useState('')
  const [preview, setPreview] = useState<Preset | undefined>(
    () =>
      panel.presetPreview?.preset ??
      (panel.tab === 'preview' && !p.demo
        ? starters.find((item) => item.id === panel.id && item.kind === 'team')
        : undefined),
  )
  const direct = panel.presetPreview && preview === panel.presetPreview.preset
  const saved = useMemo(() => readPresets(store.text, !!direct), [store.text, direct])
  const library = [...saved, ...starters]
  const [selectedId, setSelectedId] = useState(panel.id)
  const selected =
    library.find((item) => item.id === selectedId) ||
    saved[0] ||
    starters.find((item) => item.kind === 'team')!
  const custom = saved.includes(selected)
  const [deleting, setDeleting] = useState<Preset>()
  const [draft, setDraft] = useState<Draft>()
  const sameProject =
    !direct ||
    (panel.presetPreview?.scope === previewScope(p) &&
      !p.activityStale &&
      !p.storageHold &&
      (!snapshot || unique(snapshot.projects, p.id) === p))
  const latest = preview && sameProject ? library.find((item) => item.id === preview.id) : undefined
  // Storage events can arrive after a pointer press. Check at dispatch too.
  function current() {
    if (!preview || !sameProject) return false
    if (starters.includes(preview) || store.temporary) return true
    try {
      const raw = localStorage.getItem(key) ?? ''
      if (raw === store.text) return true
      return (
        JSON.stringify(readPresets(raw, true).find((item) => item.id === preview.id)) ===
        JSON.stringify(preview)
      )
    } catch {
      return false
    }
  }
  const [transfer, setTransfer] = useState<'import' | Preset>()
  const [message, setMessage] = useState('')
  const available = uniqueById(p.workers).some((w) => !w.archived)

  function choose(id?: string) {
    setSelectedId(id)
    setDeleting(undefined)
    setMessage('')
  }
  function start(kind: Preset['kind'], source?: Preset, capture = false) {
    const title = source ? source.name + ' copy' : capture ? p.name + ' team' : ''
    const roster = capture ? captureRoster(p) : undefined
    const members = source?.members ?? roster?.rows.map((row) => row.member) ?? [emptyRole()]
    const rules = roster?.rules ?? source?.rules
    setDraft({
      preset: {
        id: crypto.randomUUID(),
        kind,
        name: uniqueName(
          title,
          library.map((item) => item.name),
        ),
        members,
        ...(rules?.length && { rules }),
      },
      capture: roster,
    })
    setDeleting(undefined)
  }
  async function save(next?: Preset, current?: () => boolean) {
    if (writing.current) return
    writing.current = true
    setWriteError('')
    try {
      const expected = next ? (draft?.original?.id === next.id ? draft.original : undefined) : deleting
      await commitLibrary(key, store, expected, next, current)
      setDraft(undefined)
      setTransfer(undefined)
      choose(next?.id)
      setMessage(
        !next ? 'Preset deleted.' : next.kind === 'team' ? 'Team template saved.' : 'Role preset saved.',
      )
    } catch (error) {
      setWriteError((error as Error).message)
    } finally {
      writing.current = false
    }
  }
  const title = transfer
    ? transfer === 'import'
      ? 'Import preset'
      : 'Export preset'
    : draft
      ? draft.capture
        ? 'Capture team'
        : (draft.original ? 'Edit ' : 'New ') +
          (draft.preset.kind === 'team' ? 'team template' : 'role preset')
      : preview
        ? 'Preview · ' + preview.name
        : 'Roles & teams'
  const confirming = custom && deleting && JSON.stringify(deleting) === JSON.stringify(selected)
  return (
    <div className="rd relay-teams">
      <div className="rd-head">
        <div className="rd-symbol">
          <Users size={19} />
        </div>
        <div className="rd-fill">
          <h2 className="rd-ellipsis" title={title}>
            {title}
          </h2>
          <div className="rd-muted rd-ellipsis">
            {p.name} · {p.demo ? 'Demo' : 'Local repository'}
          </div>
        </div>
        {!draft && !preview && !transfer && (
          <div className="rd-inline rt-start">
            <button className="rd-btn rd-mini" onClick={() => start('role')}>
              <Plus size={14} /> New role
            </button>
            <button className="rd-btn rd-mini" onClick={() => start('team')}>
              <Plus size={14} /> New team
            </button>
            <button
              className="rd-btn rd-mini"
              disabled={!available}
              title={available ? 'Save active agents as a template' : 'Add an agent to capture a team'}
              onClick={() => start('team', undefined, true)}
            >
              <Bookmark size={14} /> Capture team
            </button>
          </div>
        )}
        <button className="rd-icon" aria-label="Close" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {store.temporary && (
        <div role="status" className="rd-alert">
          Browser storage unavailable. Changes last until this page closes.
        </div>
      )}
      {writeError && (
        <div className="rd-alert rd-inline" role="alert">
          <span className="rd-fill">{writeError}</span>
          <button aria-label="Dismiss save error" onClick={() => setWriteError('')}>
            <X size={14} />
          </button>
        </div>
      )}
      {transfer ? (
        <PresetTransfer
          source={transfer}
          library={library}
          p={p}
          onSave={save}
          onCancel={() => setTransfer(undefined)}
        />
      ) : draft ? (
        <Editor
          draft={draft}
          library={library}
          p={p}
          snapshot={snapshot}
          onSave={save}
          onCancel={() => setDraft(undefined)}
        />
      ) : preview ? (
        <Preview
          {...props}
          preset={preview}
          latest={latest}
          current={direct ? current : undefined}
          back={() => setPreview(undefined)}
        />
      ) : (
        <>
          <div className="rt-split rt-scroll">
            <Library items={library} selected={selected} choose={choose} />
            <div className="rt-page" key={selected.id}>
              <div className="rd-inline rd-wrap rt-summary-head">
                <div className="rt-heading">
                  <div className="rd-muted">
                    {custom ? 'Saved' : 'Built-in'}{' '}
                    {selected.kind === 'team' ? 'team template' : 'role preset'}
                  </div>
                  <h3 className="rd-title">{selected.name}</h3>
                </div>
                {custom && (
                  <button
                    className="rd-btn rd-mini"
                    onClick={() => setDraft({ preset: selected, original: selected })}
                  >
                    <Pencil size={13} /> Edit
                  </button>
                )}
                <button className="rd-btn rd-mini" onClick={() => start(selected.kind, selected)}>
                  <Copy size={13} /> Duplicate
                </button>
                {custom && (
                  <button
                    className="rd-icon"
                    aria-label="Delete"
                    title="Delete"
                    onClick={() => setDeleting(selected)}
                  >
                    <Trash2 size={15} />
                  </button>
                )}
              </div>
              {confirming && (
                <div className="rd-box rd-outline" role="alert">
                  <p>
                    Delete “{selected.name}” from this browser? Existing agents will stay in their projects.
                  </p>
                  <div className="rd-inline">
                    <button className="rd-btn rd-mini" onClick={() => setDeleting(undefined)}>
                      Cancel
                    </button>
                    <button className="rd-danger rd-mini" onClick={() => save()}>
                      Delete preset
                    </button>
                  </div>
                </div>
              )}
              <TeamRules preset={selected} />
              {selected.members.map((member, i) => (
                <MemberSummary key={i} member={member} p={p} snapshot={snapshot} />
              ))}
            </div>
          </div>
          <div className="rd-foot">
            <button className="rd-link" disabled={!!confirming} onClick={() => setTransfer('import')}>
              <Upload size={14} /> Import JSON
            </button>
            <button
              className="rd-link"
              disabled={!!confirming}
              title={'Export ' + selected.name}
              onClick={() => setTransfer(selected)}
            >
              <Download size={14} /> Export JSON
            </button>
            <span role="status" className="rd-muted rd-fill">
              {message ||
                (p.demo
                  ? 'Demo presets stay separate in this browser.'
                  : 'Saved presets are available across repositories in this browser.')}
            </span>
            <button className="rd-primary" disabled={!!confirming} onClick={() => setPreview(selected)}>
              Preview <ArrowRight size={15} />
            </button>
          </div>
        </>
      )}
    </div>
  )
}

export default function Teams(props: DetailProps) {
  return <TeamLibrary key={props.p.id} {...props} />
}
