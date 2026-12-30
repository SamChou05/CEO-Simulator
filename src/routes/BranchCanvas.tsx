import {
  ArrowRight,
  Check,
  ChevronDown,
  CirclePlus,
  Filter,
  FlaskConical,
  LockKeyhole,
  Search,
  X,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { matchesCompletionTitle } from '../../server/completion-text.mjs'
import { Avatar } from '../Avatar'
import { useMapLook } from '../office/MapAppearance'
import { accentStyle, useMapAccents } from '../office/mapAccents'
import { branchTitle, direction, type Branch, type Person, type Roster } from './branches'

type Props = {
  roster: Roster
  from: Person
  pick: (id: string) => void
  branches: Branch[]
  selected?: string
  connect: (to: Person) => void
  test: string
  simulate: (value: string) => void
  changed: Set<string>
}

function agentInfo(w: Person) {
  return [w.name, w.role, w.account].join(' · ')
}

function Agent({ person, sender }: { person: Person; sender?: boolean }) {
  const look = useMapLook()
  return (
    <span className="bb-agent">
      {look.avatars && <Avatar agent={person.worker} size={sender ? 40 : 34} />}
      <span>
        <strong>
          <bdi>{person.name}</bdi>
        </strong>
        <small>
          <bdi>{person.role}</bdi>
        </small>
      </span>
    </span>
  )
}

function wire(x: number, y: number, end: number, top: number) {
  const mid = x + (end - x) * 0.53
  const bend = x + (end - x) * 0.14
  return `M ${x} ${y} C ${mid} ${y} ${bend} ${top} ${mid} ${top} H ${end} m -6 -4 l 6 4 -6 4`
}

// Both endpoints remain native controls. Lines follow the scrolled cards and
// the actual port position at any density, zoom level or window size.
export function BranchCanvas({
  roster,
  from,
  pick,
  branches,
  selected,
  connect,
  test,
  simulate,
  changed,
}: Props) {
  const [query, search] = useState('')
  const [armed, arm] = useState(false)
  const [hover, highlight] = useState<string>()
  const graph = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const port = useRef<HTMLButtonElement>(null)
  const drag = useRef<SVGPathElement>(null)
  const press = useRef<{ id: number; x: number; y: number; moving: boolean } | undefined>(undefined)
  const suppress = useRef(false)
  const accents = useMapAccents()
  const look = useMapLook()
  const agents = Array.from(roster.people.values())
  const drafts = new Map(branches.filter((r) => r.from === from.id).map((r) => [r.to, r]))
  const phrase = query.trim().toLowerCase()
  const sample = test.trim()
  const rows = agents
    .filter((a) => a !== from)
    .map((to) => {
      const key = direction({ from: from.id, to: to.id })
      const saved = roster.existing.get(key)
      const branch = drafts.get(to.id)
      const rule = saved?.rule ?? branch
      const problem = saved ? saved.link?.rule !== 'ready' : changed.has(key)
      const matches =
        rule && sample
          ? !problem && matchesCompletionTitle(sample, rule.titleContains ?? undefined)
          : undefined
      const label = saved
        ? saved.link?.rule === 'paused'
          ? 'Paused'
          : problem
            ? 'Check rule'
            : 'Saved rule'
        : branch
          ? problem
            ? 'Check account'
            : branchTitle(branch)
          : ''
      return { to, saved, branch, key, matches, label }
    })
  const visible = rows.filter(({ to }) => agentInfo(to).toLowerCase().includes(phrase))
  const stamp = JSON.stringify(agents.map((w) => [w.id, w.name, w.role, w.accountId, w.account]))
  function cancel() {
    if (press.current) suppress.current = true
    press.current = undefined
    drag.current?.removeAttribute('d')
    highlight(undefined)
    arm(false)
  }
  useLayoutEffect(() => {
    cancel()
    window.addEventListener('blur', cancel)
    return () => window.removeEventListener('blur', cancel)
  }, [stamp, from.id])
  useLayoutEffect(() => {
    const container = graph.current!
    const scroll = list.current!
    function draw() {
      if (!port.current) return
      const frame = container.getBoundingClientRect()
      const start = port.current.getBoundingClientRect()
      const x = start.left + start.width / 2 - frame.left
      const y = start.top + start.height / 2 - frame.top
      const targets = scroll.querySelectorAll('[data-recipient]')
      container.querySelectorAll<SVGPathElement>('[data-wire]').forEach((path, i) => {
        const card = targets[i].getBoundingClientRect()
        const top = card.top + card.height / 2 - frame.top
        if (top < 0 || top > frame.height) path.removeAttribute('d')
        else path.setAttribute('d', wire(x, y, card.left - frame.left - 4, top))
      })
    }
    draw()
    const observer = new ResizeObserver(draw)
    observer.observe(container)
    observer.observe(scroll.firstElementChild!)
    scroll.addEventListener('scroll', draw)
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', draw)
    }
  }, [from.id, stamp, visible.length, look.compact, branches.length])
  useLayoutEffect(() => {
    if (!selected) return
    const target = list.current?.querySelector('[aria-pressed="true"]')
    if (!target) search('')
    target?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  function target(e: PointerEvent) {
    const button = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLButtonElement>('[data-recipient]')
    if (button && list.current?.contains(button) && !button.disabled) return button.dataset.recipient
  }
  function move(e: PointerEvent) {
    const start = press.current
    if (!start || start.id !== e.pointerId || !port.current || !graph.current) return
    if (!start.moving && Math.hypot(e.clientX - start.x, e.clientY - start.y) < 5) return
    start.moving = true
    const frame = graph.current.getBoundingClientRect()
    const origin = port.current.getBoundingClientRect()
    drag.current?.setAttribute(
      'd',
      wire(
        origin.left + origin.width / 2 - frame.left,
        origin.top + origin.height / 2 - frame.top,
        e.clientX - frame.left,
        e.clientY - frame.top,
      ),
    )
    highlight(target(e))
  }
  function finish(e: PointerEvent) {
    if (press.current?.id !== e.pointerId) return
    if (!press.current.moving) {
      press.current = undefined
      return
    }
    const id = target(e)
    cancel()
    const to = id && roster.people.get(id)
    if (to && !roster.existing.has(direction({ from: from.id, to: to.id }))) connect(to)
  }
  return (
    <div
      className="bb-board"
      data-grid={look.grid}
      data-compact={look.compact}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && (armed || press.current)) {
          e.preventDefault()
          cancel()
          port.current?.focus()
        }
      }}
    >
      <div className="bb-hint">
        <span>
          {armed ? 'Choose a recipient to add a branch.' : 'Drag from the sender or choose a recipient.'}
        </span>
        {agents.length > 6 && (
          <label className="bb-search">
            <Search size={14} />
            <input
              type="search"
              aria-label="Find recipient"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder="Find recipient"
            />
          </label>
        )}
      </div>
      <div ref={graph} className="bb-diagram">
        <svg aria-hidden className="bb-wires" width="100%" height="100%">
          {visible.map(({ key, to, branch, saved, matches }) => (
            <path
              data-wire
              key={key}
              style={accentStyle(branch?.color ?? accents.sender(to.id) ?? 'Violet')}
              data-linked={!!(branch || saved)}
              data-saved={!!saved}
              data-match={matches}
              data-active={to.id === hover || key === selected}
            />
          ))}
          <path ref={drag} className="bb-drag" />
        </svg>
        <div className="bb-source">
          <div className="bb-node">
            <span className="bb-kicker">Sender</span>
            <div className="bb-picker" title={agentInfo(from)}>
              <Agent person={from} sender />
              <ChevronDown size={15} />
              <select
                aria-label="Sender"
                value={from.id}
                onChange={(e) => {
                  search('')
                  pick(e.target.value)
                }}
              >
                {agents.map((w) => (
                  <option key={w.id} value={w.id}>
                    {agentInfo(w)}
                  </option>
                ))}
              </select>
            </div>
            <small>Task completed</small>
          </div>
          <button
            type="button"
            className="bb-port"
            ref={port}
            aria-label={'Connect from ' + from.name}
            title="Drag to an agent or choose a recipient"
            aria-pressed={armed}
            onClick={(e) => {
              if (e.detail && suppress.current) return
              arm(!armed)
              if (!armed && !e.detail)
                list.current?.querySelector<HTMLButtonElement>('[data-recipient]:not(:disabled)')?.focus()
            }}
            onPointerDown={(e) => {
              if (!e.isPrimary || e.button !== 0) return
              suppress.current = false
              e.currentTarget.setPointerCapture(e.pointerId)
              press.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moving: false }
            }}
            onPointerMove={move}
            onPointerUp={finish}
            onPointerCancel={cancel}
          >
            <ArrowRight size={17} />
          </button>
        </div>
        <div className="bb-targets" ref={list}>
          <div>
            {visible.map(({ key, to, saved, branch, label, matches }) => (
              <button
                type="button"
                key={key}
                data-recipient={to.id}
                disabled={!!saved && !saved.link && !branch}
                style={accentStyle(branch?.color ?? accents.sender(to.id) ?? 'Violet')}
                className="bb-target bb-node"
                data-match={matches}
                data-hover={hover === to.id}
                data-linked={!!branch && !saved}
                data-saved={!!saved}
                aria-label={
                  (branch ? 'Edit branch to ' : saved ? 'Open saved rule to ' : 'Add branch to ') + to.name
                }
                aria-pressed={selected === key}
                title={[agentInfo(to), label].filter(Boolean).join(' · ')}
                onClick={() => {
                  cancel()
                  connect(to)
                }}
              >
                <Agent person={to} />
                <span className="bb-status">
                  {saved ? (
                    <LockKeyhole size={15} />
                  ) : branch ? (
                    <Check size={16} />
                  ) : (
                    <CirclePlus size={19} />
                  )}
                </span>
                {label && (
                  <span className="bb-condition">
                    {matches === undefined ? (
                      <Filter size={12} />
                    ) : matches ? (
                      <Check size={13} />
                    ) : (
                      <X size={13} />
                    )}
                    <span>{matches === undefined ? label : matches ? 'Matches' : 'Skipped'}</span>
                  </span>
                )}
              </button>
            ))}
            {!visible.length && <small>{phrase ? 'No recipients found' : 'No eligible recipients'}</small>}
          </div>
        </div>
      </div>
      <div className="bb-test">
        <label>
          <FlaskConical size={16} />
          <span>Test title</span>
          <input
            type="search"
            aria-label="Test title"
            placeholder="Try a task title…"
            value={test}
            maxLength={500}
            onChange={(e) => simulate(e.target.value)}
          />
        </label>
        <small role="status">
          {sample
            ? rows.filter((r) => r.matches).length + ' of ' + rows.filter((r) => r.label).length + ' match'
            : 'Preview only'}
        </small>
      </div>
    </div>
  )
}
