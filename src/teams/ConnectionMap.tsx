import { useState, type Ref } from 'react'
import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, GitFork, Pencil, Plus } from 'lucide-react'
import { Avatar } from '../Avatar'
import type { Preset } from './presets.mjs'
import type { Row } from './batch.mjs'
import './connection-map.css'

type Props = {
  preset: Preset
  rows?: Row[]
  edit?: (from: number, to: number) => void
  toggle?: Ref<HTMLButtonElement>
}

const pageSize = 5
const distinct = (slots: number[]) => [...new Set(slots)]

// Each column names the original template slots. A skipped preview row
// never shifts the IDs of later members, even with project-specific names.
export function ConnectionMap({ preset, rows, edit, toggle }: Props) {
  const [expanded, setExpanded] = useState(!edit && (preset.rules?.length ?? 0) <= pageSize)
  const [sender, setSender] = useState<number>()
  const [target, setTarget] = useState<number>()
  const [page, setPage] = useState(0)
  const people = new Map(
    rows
      ? rows.map(({ slot, member }) => [slot, member] as const)
      : preset.members.map((member, slot) => [slot, member] as const),
  )
  const rules = (preset.rules ?? []).filter(({ from, to }) => people.has(from) && people.has(to))
  if (!edit && !rules.length)
    return <p className="rd-muted rt-no-links">No completion rules for these agents.</p>

  const slots = [...people.keys()]
  const names = new Map(slots.map((slot) => [slot, people.get(slot)!.name.trim() || 'Agent ' + (slot + 1)]))
  const labels = [...names.values()].map((name) => name.toLowerCase())
  if (new Set(labels).size !== labels.length) {
    for (const [i, name] of labels.entries()) {
      if (labels.indexOf(name) !== labels.lastIndexOf(name))
        names.set(slots[i], '#' + (slots[i] + 1) + ' ' + names.get(slots[i]))
    }
  }
  const bySender = new Map<number, number[]>()
  for (const { from, to } of rules) {
    if (!bySender.has(from)) bySender.set(from, [])
    bySender.get(from)!.push(to)
  }
  const senders = distinct([...bySender.keys(), ...(edit ? slots : [])])
  const recipients = distinct([...rules.map((r) => r.to), ...(edit ? slots : [])])
  // Only a small overview needs all the curves. In a larger team, follow
  // one sender at a time and keep every recipient available by name.
  const large = Math.max(senders.length, recipients.length) > pageSize || rules.length > 8
  const from = sender !== undefined && senders.includes(sender) ? sender : large ? senders[0] : undefined
  const left = large ? [from!] : senders
  const outgoing = from !== undefined ? (bySender.get(from) ?? []) : []
  const choices = large
    ? distinct([...outgoing, ...(edit ? slots.filter((s) => s !== from) : [])])
    : recipients
  const recipient = target !== undefined && target !== from && choices.includes(target) ? target : undefined
  const pages = Math.ceil(choices.length / pageSize)
  const current =
    recipient !== undefined ? Math.floor(choices.indexOf(recipient) / pageSize) : Math.min(page, pages - 1)
  const right = choices.slice(current * pageSize, (current + 1) * pageSize)
  const visible = rules.filter((r) => left.includes(r.from) && right.includes(r.to))
  const height = Math.max(left.length, right.length) * 44
  const y = (column: number[], slot: number) =>
    height / 2 + (column.indexOf(slot) - (column.length - 1) / 2) * 44
  const exists = recipient !== undefined && outgoing.includes(recipient)
  function chooseSender(slot: number) {
    setSender(slot)
    setTarget(undefined)
    setPage(0)
  }
  function chooseRecipient(slot: number) {
    // A new connection can change the ordering of the sender list.
    // Pin even the initial selection before exposing an editing action.
    setSender(from)
    setTarget(slot)
  }
  function person(slot: number, sending: boolean) {
    const member = people.get(slot)!
    const name = names.get(slot)!
    const selected = slot === (sending ? from : recipient)
    const label = (sending ? 'Sender ' : 'Recipient ') + name
    const title = name + (member.role ? ' · ' + member.role : '')
    const body = (
      <>
        <Avatar skin={member.skin} size={22} />
        <bdi className="rd-ellipsis">{name}</bdi>
        {edit && sending && <small>{bySender.get(slot)?.length ?? 0}</small>}
        {edit &&
          !sending &&
          from !== undefined &&
          slot !== from &&
          (outgoing.includes(slot) ? <Pencil size={12} /> : <Plus size={13} />)}
      </>
    )
    const className = 'rt-flow-person' + (!sending && outgoing.includes(slot) ? ' rt-flow-linked' : '')
    return edit && !(large && sending) ? (
      <button
        key={slot}
        type="button"
        className={className}
        title={title}
        aria-label={label}
        aria-description={
          sending
            ? (bySender.get(slot)?.length ?? 0) + ' proposed rules'
            : outgoing.includes(slot)
              ? 'Proposed rule'
              : undefined
        }
        aria-pressed={selected}
        disabled={!sending && (from === undefined || slot === from)}
        onClick={() => (sending ? chooseSender(slot) : chooseRecipient(slot))}
      >
        {body}
      </button>
    ) : (
      <span key={slot} className={className} title={title}>
        {body}
      </span>
    )
  }
  return (
    <div className="rt-flow">
      <button
        type="button"
        className="rt-flow-toggle"
        ref={toggle}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <GitFork size={15} />
        {edit ? 'Connect agents' : 'Proposed connections'}
        <span className="rd-muted">{rules.length}</span>
        <ChevronDown size={15} />
      </button>
      {expanded && (
        <div className="rt-flow-body">
          <div className="rt-flow-labels">
            <span>Sender</span>
            <ArrowRight size={15} />
            <span>Recipient</span>
          </div>
          {large && (
            <div className="rd-inline rt-flow-choose">
              <select
                aria-label="Show sender"
                value={from}
                onChange={(e) => chooseSender(Number(e.target.value))}
              >
                {senders.map((slot) => (
                  <option key={slot} value={slot}>
                    {names.get(slot)} · {bySender.get(slot)?.length ?? 0}
                  </option>
                ))}
              </select>
              {edit && (
                <select
                  aria-label="Find recipient"
                  value={recipient ?? ''}
                  onChange={(e) => chooseRecipient(Number(e.target.value))}
                >
                  <option value="" disabled>
                    Choose recipient…
                  </option>
                  {choices.map((slot) => (
                    <option key={slot} value={slot}>
                      {names.get(slot)}
                    </option>
                  ))}
                </select>
              )}
            </div>
          )}
          <div className="rt-flow-grid" style={{ height }}>
            <div>{left.map((slot) => person(slot, true))}</div>
            <svg
              viewBox={'0 0 100 ' + height}
              preserveAspectRatio="none"
              role="img"
              aria-label={
                visible.length
                  ? visible.map((r) => names.get(r.from) + ' to ' + names.get(r.to)).join(', ')
                  : 'No connections shown'
              }
            >
              {visible.map(({ from: a, to: b }) => {
                const start = y(left, a)
                const end = y(right, b)
                return (
                  <path
                    key={a + '-' + b}
                    opacity={from !== undefined && from !== a ? 0.2 : 1}
                    d={`M0 ${start} C45 ${start} 55 ${end} 96 ${end}`}
                  />
                )
              })}
            </svg>
            <div>
              {right.map((slot) => (
                <div className="rt-flow-target" key={slot}>
                  {visible.some((r) => r.to === slot) && <ChevronRight size={14} />}
                  {person(slot, false)}
                </div>
              ))}
            </div>
          </div>
          {pages > 1 && (
            <div className="rd-inline rt-flow-pager">
              <button
                type="button"
                className="rd-icon"
                aria-label="Previous recipients"
                disabled={current === 0}
                onClick={() => {
                  setTarget(undefined)
                  setPage(current - 1)
                }}
              >
                <ChevronLeft size={15} />
              </button>
              <span className="rd-muted" role="status">
                {current + 1} / {pages}
              </span>
              <button
                type="button"
                className="rd-icon"
                aria-label="Next recipients"
                disabled={current + 1 === pages}
                onClick={() => {
                  setTarget(undefined)
                  setPage(current + 1)
                }}
              >
                <ChevronRight size={15} />
              </button>
            </div>
          )}
          {edit && (
            <div className="rt-flow-step rd-inline rd-wrap">
              <span className="rd-muted rd-fill" role="status">
                {from === undefined ? (
                  'Choose a sender, then a recipient.'
                ) : recipient === undefined ? (
                  <>
                    Choose who should hear from <bdi>{names.get(from)}</bdi>.
                  </>
                ) : (
                  <>
                    <bdi>{names.get(from)}</bdi> → <bdi>{names.get(recipient)}</bdi> · Template only
                  </>
                )}
              </span>
              {from !== undefined && recipient !== undefined && (
                <button type="button" className="rd-btn rd-mini" onClick={() => edit(from, recipient)}>
                  {exists ? <Pencil size={13} /> : <Plus size={13} />}
                  {exists ? 'Edit rule' : 'Add draft rule'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
