import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, Crown, Plus, Trash2 } from 'lucide-react'
import { Avatar } from '../Avatar'
import { MemberFields, type Destination } from './Member'
import {
  emptyRole,
  removeMemberRules,
  uniqueName,
  presetGuidance,
  type Preset,
  type Role,
} from './presets.mjs'
import { draftRule, MemberRules } from './TeamRules'
import { ConnectionMap } from './ConnectionMap'
import { CapturePicker } from './CapturePicker'
import { captureCurrent, captureIds, captureRoster, selectCapture, type Capture } from './capture'

export type Draft = { preset: Preset; original?: Preset; capture?: Capture }

type Props = Destination & {
  draft: Draft
  library: Preset[]
  onCancel: () => void
  onSave: (preset: Preset, current?: () => boolean) => void
}

export function Editor({ draft, library, p, snapshot, onCancel, onSave }: Props) {
  const [preset, setPreset] = useState(draft.preset)
  const [index, setIndex] = useState(0)
  const [jump, setJump] = useState<{ from: number; to: number }>()
  const [fieldJump, setFieldJump] = useState<'name' | 'role'>()
  const connections = useRef<HTMLButtonElement>(null)
  const page = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!jump) return
    const target = page.current?.querySelector<HTMLElement>('[data-recipient="' + jump.to + '"]')
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: 'center' })
  }, [jump])
  useLayoutEffect(() => {
    if (!fieldJump) return
    page.current?.querySelector<HTMLInputElement>('[data-member-field="' + fieldJump + '"]')?.focus()
    setFieldJump(undefined)
  }, [fieldJump])
  const [captured, setCaptured] = useState(draft.capture)
  const [choosing, setChoosing] = useState(false)
  const source = useMemo(() => draft.capture && captureRoster(p), [draft.capture, p])
  const skipped = source ? p.workers.filter((w) => !w.archived).length - source.rows.length : 0
  const unavailable =
    captured &&
    (captured.scope !== source?.scope ||
      (snapshot && snapshot.projects.filter((project) => project.id === p.id).length !== 1))
  const changed = useMemo(() => captured && source && !captureCurrent(captured, source), [captured, source])
  const latest = useRef<Preset | undefined>(undefined)
  useLayoutEffect(() => {
    if (captured && !unavailable && !changed && !choosing) latest.current = preset
    return () => {
      latest.current = undefined
    }
  }, [captured, unavailable, changed, choosing, preset])
  const { members } = preset
  const isTeam = preset.kind === 'team'
  const otherLead = members.find((m, i) => i !== index && m.lead)
  const stale =
    draft.original &&
    JSON.stringify(draft.original) !== JSON.stringify(library.find((l) => l.id === draft.original?.id))
  const { message: issue, target } = presetGuidance(preset, library)

  function openRule(from: number, to: number) {
    const rules = preset.rules ?? []
    if (!rules.some((r) => r.from === from && r.to === to))
      setPreset({ ...preset, rules: [...rules, draftRule(from, to)] })
    setIndex(from)
    setJump({ from, to })
  }
  function backToConnections() {
    connections.current?.focus({ preventScroll: true })
    connections.current?.scrollIntoView({ block: 'start' })
  }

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
    setJump(undefined)
    setPreset({ ...preset, members: [...members, member] })
    setIndex(members.length)
  }
  function remove() {
    const next = members.filter((_, i) => i !== index)
    if (captured?.rows[index]) {
      const ids = captureIds(captured)
      ids.delete(captured.rows[index].id)
      setCaptured(selectCapture(captured, ids))
    }
    setJump(undefined)
    setPreset({ ...preset, members: next, rules: removeMemberRules(preset.rules ?? [], index) })
    setIndex(Math.min(index, next.length - 1))
  }

  if (choosing && captured && source && !unavailable)
    return (
      <CapturePicker
        original={captured}
        source={source}
        draft={preset}
        skipped={skipped}
        cancel={() => setChoosing(false)}
        apply={(selection, next) => {
          setCaptured(selection)
          setJump(undefined)
          setPreset(next)
          setIndex(0)
          setChoosing(false)
        }}
      />
    )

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
          {captured && (
            <>
              <div className="rd-inline rd-wrap">
                <button className="rd-btn rd-mini" onClick={() => setChoosing(true)} disabled={!!unavailable}>
                  Choose agents
                </button>
                <span className="rd-muted">
                  {captured.rows.length} captured · {preset.rules?.length ?? 0}{' '}
                  {preset.rules?.length === 1 ? 'completion rule' : 'completion rules'}
                </span>
              </div>
              <p className="rd-muted">
                Chats, tasks, accounts and checkout paths stay in this project.
                {!!preset.rules?.length && ' Review each sender’s notes before sharing.'}
                {!!skipped && ' Agents with missing or duplicate IDs are unavailable.'}
              </p>
              {(changed || unavailable) && (
                <p className="rd-alert" role="alert">
                  {unavailable
                    ? 'Project unavailable. Reopen the capture from the intended project.'
                    : 'Agents or rules changed. Choose agents again to review the latest settings.'}
                </p>
              )}
            </>
          )}
          {isTeam && members.length > 1 && (
            <ConnectionMap key={members.length} preset={preset} edit={openRule} toggle={connections} />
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
          <div className="rt-page rd-stack" key={index} ref={page}>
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
            {isTeam && (
              <MemberRules
                index={index}
                preset={preset}
                jump={jump?.from === index ? { to: jump.to, back: backToConnections } : undefined}
                update={(rules) => setPreset({ ...preset, rules })}
              />
            )}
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
        {target && (
          <button
            type="button"
            className="rd-link"
            onClick={() => {
              setJump(undefined)
              setIndex(target.index)
              setFieldJump(target.field)
            }}
          >
            Edit {isTeam ? 'agent ' + (target.index + 1) : 'agent'}{' '}
            {target.field === 'name' ? 'name' : 'purpose'}
          </button>
        )}
        <button type="button" className="rd-btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="button"
          className="rd-primary"
          disabled={!!issue || !!changed || !!unavailable}
          onClick={() => {
            if (!issue && !changed && !unavailable)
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
                captured ? () => latest.current === preset : undefined,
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
