import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Destinations, SpaceIcon, type Navigation } from '../desks/Switcher'
import { deskNames, type Destination } from '../desks/types'

export default function SpaceMenu({
  active,
  select,
  customSpaces,
  refreshSnapshot,
}: Navigation & { active: Destination }) {
  const [open, set] = useState(false)
  const host = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const name =
    customSpaces?.find((space) => space.id === active)?.name ?? deskNames[active as keyof typeof deskNames]
  useEffect(() => {
    if (!open) return
    function outside(event: Event) {
      if (
        event.target instanceof Element &&
        !event.target.closest('dialog.workspace-tools,dialog.memory-dialog,dialog.mcp-dialog') &&
        !host.current?.contains(event.target)
      )
        set(false)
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
      className="pane-space"
      ref={host}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape' && !(event.target as Element).closest('dialog')) {
          event.preventDefault()
          set(false)
          trigger.current?.focus()
        }
      }}
    >
      <button
        ref={trigger}
        className="pane-space-trigger"
        aria-label={'Switch workspace · ' + name}
        aria-expanded={open}
        onClick={() => set(!open)}
      >
        <SpaceIcon name={active} />
        <strong>{name}</strong>
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className="space-menu">
          <Destinations
            active={active}
            select={(next) => {
              set(false)
              trigger.current?.focus()
              if (next !== active) select(next)
            }}
            customSpaces={customSpaces}
            refreshSnapshot={refreshSnapshot}
          />
        </div>
      )}
    </div>
  )
}
