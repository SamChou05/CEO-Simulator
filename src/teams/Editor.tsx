import { useState } from 'react'
import { Check, Crown, Plus, Trash2 } from 'lucide-react'
import { Avatar } from '../Avatar'
import { MemberFields, type Destination } from './Member'
import { emptyRole, uniqueName, validatePreset, type Preset, type Role } from './presets.mjs'

export type Draft = { preset: Preset; original?: Preset; capture?: boolean }

type Props = Destination & {
  draft: Draft
  library: Preset[]
  onCancel: () => void
  onSave: (preset: Preset) => void
}

export function Editor({ draft, library, p, snapshot, onCancel, onSave }: Props) {
  const [preset, setPreset] = useState(draft.preset)
  const [index, setIndex] = useState(0)
  const { members } = preset
  const isTeam = preset.kind === 'team'
  const otherLead = members.find((m, i) => i !== index && m.lead)
  const stale =
    draft.original &&
    JSON.stringify(draft.original) !== JSON.stringify(library.find((l) => l.id === draft.original?.id))
  const issue = validatePreset(preset, library)

  function update(next: Role) {
    setPreset({
      ...preset,
      members: members.map((m, i) => (i === index ? next : next.lead && m.lead ? { ...m, lead: false } : m)),
    })
  }
  function add(source?: Role) {
    // Fill the untouched placeholder when a team starts from a role preset.
    if (source && members === draft.preset.members && !members[0].name) {
      update(source)
      return
    }
    const role = source || emptyRole(members.length % 6)
    const name = uniqueName(
      role.name,
      members.map((m) => m.name),
    )
    const member = { ...role, name, lead: role.lead && !members.some((m) => m.lead) }
    setPreset({ ...preset, members: [...members, member] })
    setIndex(members.length)
  }
  function remove() {
    const next = members.filter((_, i) => i !== index)
    setPreset({ ...preset, members: next })
    setIndex(Math.min(index, next.length - 1))
  }

  return (
    <>
      <div className="rt-editor rt-scroll">
        <div className="rt-editor-title rd-stack rd-tight">
          <label className="rd-field">
            {isTeam ? 'Team template name' : 'Role preset name'}
            <input
              autoFocus
              autoComplete="off"
              required
              value={preset.name}
              placeholder={isTeam ? 'e.g. Release team' : 'e.g. Accessibility reviewer'}
              onChange={(e) => setPreset({ ...preset, name: e.target.value })}
            />
          </label>
          {draft.capture && (
            <p className="rd-muted">
              Includes active agents and their settings. Chats, tasks, branches and paths stay in this
              project.
            </p>
          )}
        </div>
        <div className={isTeam ? 'rt-split' : 'rt-single'}>
          {isTeam && (
            <aside className="rt-side">
              <div className="rt-wide rd-stack rd-tight">
                <div className="rt-label">Agents · {members.length}</div>
                {members.map((m, i) => (
                  <button
                    key={i}
                    type="button"
                    className="rt-choice"
                    aria-pressed={index === i}
                    onClick={() => setIndex(i)}
                  >
                    <Avatar skin={m.skin} size={25} />
                    <span className="rd-ellipsis rd-fill">{m.name.trim() || 'Agent ' + (i + 1)}</span>
                    {m.lead && <Crown size={14} aria-label="Lead" />}
                  </button>
                ))}
              </div>
              <select
                className="rt-narrow"
                aria-label="Agent to edit"
                value={index}
                onChange={(e) => setIndex(Number(e.target.value))}
              >
                {members.map((m, i) => (
                  <option key={i} value={i}>
                    {m.name.trim() || 'Agent ' + (i + 1)}
                    {m.lead && ' · Lead'}
                  </option>
                ))}
              </select>
              <div className="rt-add">
                <button type="button" className="rd-btn rd-mini" onClick={() => add()}>
                  <Plus size={14} /> Add agent
                </button>
                <select
                  aria-label="Add from role preset"
                  value=""
                  onChange={(e) => {
                    const role = library.find((item) => item.id === e.target.value)
                    if (role) add(role.members[0])
                  }}
                >
                  <option value="" disabled>
                    Add from role preset…
                  </option>
                  {library
                    .filter((item) => item.kind === 'role')
                    .map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                </select>
              </div>
            </aside>
          )}
          <div className="rt-page rd-stack" key={index}>
            {isTeam && (
              <div className="rd-inline rd-space">
                <strong>
                  Agent {index + 1} of {members.length}
                </strong>
                <button
                  type="button"
                  className="rd-link rd-warn"
                  disabled={members.length === 1}
                  onClick={remove}
                >
                  <Trash2 size={13} /> Remove agent
                </button>
              </div>
            )}
            <MemberFields
              member={members[index]}
              p={p}
              snapshot={snapshot}
              onChange={update}
              otherLead={otherLead?.name}
            />
          </div>
        </div>
      </div>
      <div className="rd-foot">
        <div role="status" className="rd-fill rd-muted">
          {issue ||
            (stale
              ? 'This preset changed in another tab. Save a copy to keep these edits.'
              : 'Saves in this browser. Existing agents stay unchanged.')}
        </div>
        <button type="button" className="rd-btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="rd-primary"
          disabled={!!issue}
          onClick={() => {
            if (!issue)
              onSave(
                stale
                  ? {
                      ...preset,
                      id: crypto.randomUUID(),
                      name: uniqueName(
                        preset.name,
                        library.map((l) => l.name),
                      ),
                    }
                  : preset,
              )
          }}
        >
          <Check size={15} />
          {stale ? 'Save a copy' : draft.original ? 'Save changes' : isTeam ? 'Save team' : 'Save role'}
        </button>
      </div>
    </>
  )
}
