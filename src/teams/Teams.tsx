import { useMemo, useState } from 'react'
import { ArrowRight, Bookmark, Copy, Pencil, Plus, Trash2, Users, X } from 'lucide-react'
import { Avatar } from '../Avatar'
import { useLocalText } from '../localDrafts'
import type { DetailProps } from '../types'
import { Editor, type Draft } from './Editor'
import { MemberSummary } from './Member'
import { Preview } from './Preview'
import { captureTeam, emptyRole, readPresets, starters, uniqueName, type Preset } from './presets.mjs'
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
  const store = useLocalText(p.demo ? 'relay:teams:v1:demo' : 'relay:teams:v1')
  const saved = useMemo(() => readPresets(store.text), [store.text])
  const library = [...saved, ...starters]
  const [selectedId, setSelectedId] = useState(panel.id)
  const selected =
    library.find((item) => item.id === selectedId) ||
    saved[0] ||
    starters.find((item) => item.kind === 'team')!
  const custom = saved.includes(selected)
  const [deleting, setDeleting] = useState<Preset>()
  const [draft, setDraft] = useState<Draft>()
  const [preview, setPreview] = useState<Preset>()
  const [message, setMessage] = useState('')
  const available = p.workers.some((w) => !w.archived)

  function choose(id?: string) {
    setSelectedId(id)
    setDeleting(undefined)
    setMessage('')
  }
  function start(kind: Preset['kind'], source?: Preset, capture = false) {
    const title = source ? source.name + ' copy' : capture ? p.name + ' team' : ''
    const members = source?.members ?? (capture ? captureTeam(p) : [emptyRole()])
    setDraft({
      preset: {
        id: crypto.randomUUID(),
        kind,
        name: uniqueName(
          title,
          library.map((item) => item.name),
        ),
        members,
      },
      capture,
    })
    setDeleting(undefined)
  }
  function save(next: Preset) {
    store.setText(JSON.stringify([next, ...saved.filter((item) => item.id !== next.id)]))
    setDraft(undefined)
    choose(next.id)
    setMessage(next.kind === 'team' ? 'Team template saved.' : 'Role preset saved.')
  }
  const title = draft
    ? draft.capture
      ? 'Capture team'
      : (draft.original ? 'Edit ' : 'New ') + (draft.preset.kind === 'team' ? 'team template' : 'role preset')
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
        {!draft && !preview && (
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
      {draft ? (
        <Editor
          draft={draft}
          library={library}
          p={p}
          snapshot={snapshot}
          onSave={save}
          onCancel={() => setDraft(undefined)}
        />
      ) : preview ? (
        <Preview {...props} preset={preview} back={() => setPreview(undefined)} />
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
                    <button
                      className="rd-danger rd-mini"
                      onClick={() => {
                        store.setText(JSON.stringify(saved.filter((item) => item.id !== selected.id)))
                        choose()
                        setMessage('Preset deleted.')
                      }}
                    >
                      Delete preset
                    </button>
                  </div>
                </div>
              )}
              {selected.members.map((member, i) => (
                <MemberSummary key={i} member={member} p={p} snapshot={snapshot} />
              ))}
            </div>
          </div>
          <div className="rd-foot">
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
