import { CalendarCheck2, Check, ChevronsUpDown, Clapperboard, CodeXml, ListChecks } from 'lucide-react'
import { useRef, useState, useEffect } from 'react'
import { deskNames, type Destination } from './types'
import './switcher.css'

const icons = { coding: CodeXml, content: Clapperboard, operations: ListChecks, today: CalendarCheck2 }
export function SpaceIcon({ name }: { name: Destination }) {
  const Icon = icons[name]
  return (
    <span className={'space-icon space-' + name}>
      <Icon size={16} />
    </span>
  )
}
export function Destinations({ active, select }: { active: Destination; select: (d: Destination) => void }) {
  return (
    <div className="space-links" role="group" aria-label="Workspaces">
      {(['today', 'coding', 'content', 'operations'] as const).map((d) => (
        <button
          key={d}
          type="button"
          aria-current={d === active ? 'page' : undefined}
          onClick={() => select(d)}
        >
          <SpaceIcon name={d} />
          {deskNames[d]}
          {d === active && <Check size={15} />}
        </button>
      ))}
    </div>
  )
}
export function Switcher({ select }: { select: (d: Destination) => void }) {
  const [open, set] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: Event) => {
      if (!host.current?.contains(e.target as Node)) set(false)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
    }
  }, [open])
  return (
    <div
      className="space-switch"
      ref={host}
      onKeyDown={(e) => {
        if (open && e.key === 'Escape') {
          e.stopPropagation()
          e.preventDefault()
          set(false)
          toggle.current?.focus()
        }
      }}
    >
      <button
        type="button"
        className="space-trigger"
        ref={toggle}
        aria-label="Switch workspace"
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        <img src="/relay.svg" alt="" width={30} height={30} />
        <span>
          Relay<small>Coding</small>
        </span>
        <ChevronsUpDown size={15} />
      </button>
      {open && (
        <div className="space-menu">
          <Destinations
            active="coding"
            select={(d) => {
              set(false)
              toggle.current?.focus()
              if (d !== 'coding') select(d)
            }}
          />
        </div>
      )}
    </div>
  )
}
