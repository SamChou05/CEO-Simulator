import { useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { ChevronDown, Target, TriangleAlert, X } from 'lucide-react'
import type { MissionProject } from './plan'
import type { RunRef } from './runSelection'
import { allMissions, missionChoices, uniqueById } from './missionChoices'
import './runPicker.css'

type Props = {
  projects: MissionProject[]
  value: RunRef[]
  onChange: (next: RunRef[]) => void
}

const keyOf = (ref: RunRef) => JSON.stringify([ref?.project, ref?.mission])
type Row = { ref: RunRef; key: string; name: string; detail: string; title: string }

function catalog(projects: MissionProject[]) {
  const names = new Map<string, number>()
  const rows = new Map<string, Row>()
  const unique = uniqueById(projects)
  for (const p of unique) names.set(p.name, (names.get(p.name) ?? 0) + 1)
  const groups = unique.flatMap((p) => {
    if (!p.missions?.length) return []
    const label = names.get(p.name)! > 1 ? p.name + ' · ' + p.id : p.name
    const items = missionChoices(p.missions).map(({ mission, name, timestamp }) => {
      const ref = { project: p.id, mission: mission.id }
      const key = keyOf(ref)
      const title = label + ' · ' + name + ' · ' + timestamp
      const row = { ref, key, name, detail: timestamp, title }
      rows.set(key, row)
      return row
    })
    return items.length ? [{ id: p.id, label, items }] : []
  })
  return { groups, rows }
}

// The surrounding work list scrolls independently. Keep the popup inside the
// viewport, even when the trigger wraps to the right of the search field.
function position({ left, top, bottom }: DOMRect, panel: HTMLElement) {
  const below = window.innerHeight - bottom - 14
  const above = top - 14
  const up = below < Math.min(260, above)
  const room = up ? above : below
  const overlay = room < 160
  panel.style.left = Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8)) + 'px'
  panel.style.top = overlay ? '8px' : up ? 'auto' : bottom + 6 + 'px'
  panel.style.bottom = up && !overlay ? window.innerHeight - top + 6 + 'px' : 'auto'
  panel.style.maxHeight = Math.min(390, overlay ? window.innerHeight - 16 : room) + 'px'
}

export function RunPicker({ projects, value, onChange }: Props) {
  const id = useId()
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const { groups, rows } = useMemo(() => catalog(projects), [projects])
  const refs = Array.isArray(value) ? value : [value]
  const selected = new Map(refs.map((ref) => [keyOf(ref), ref]))
  const missing: Row[] = []
  for (const [key, ref] of selected) {
    if (rows.has(key)) continue
    const detail =
      ref?.project && ref?.mission ? ref.project + ' · ' + ref.mission : 'Invalid saved selection'
    missing.push({ key, ref, name: 'Unavailable mission', detail, title: 'Unavailable mission · ' + detail })
  }
  const available = rows.size > 0 || selected.size > 0
  const single = selected.size === 1 ? (rows.get(keyOf(refs[0])) ?? missing[0]) : undefined
  const summary = single?.name ?? (selected.size ? selected.size + ' missions' : allMissions)
  const description =
    single?.title ??
    (selected.size
      ? summary + (missing.length ? ' · ' + missing.length + ' unavailable' : '')
      : 'All missions, including work outside missions.')

  function close() {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!expanded) return
    if (!available) {
      setExpanded(false)
      return
    }
    const panel = popup.current!
    const button = trigger.current!
    function align(e?: Event) {
      if (e?.target instanceof Node && panel.contains(e.target)) return
      const rect = button.getBoundingClientRect()
      if (rect.bottom <= 0 || rect.top >= window.innerHeight) setExpanded(false)
      else position(rect, panel)
    }
    function outside(e: Event) {
      if (!root.current?.contains(e.target as Node)) setExpanded(false)
    }
    align()
    const first =
      panel.querySelector<HTMLInputElement>('input:checked') ?? panel.querySelector<HTMLInputElement>('input')
    first?.focus()
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('scroll', align, true)
    window.addEventListener('resize', align)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('scroll', align, true)
      window.removeEventListener('resize', align)
    }
  }, [expanded, available])

  function keyboard(e: KeyboardEvent) {
    if (!expanded || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      close()
      return
    }
    if (!(e.target instanceof HTMLInputElement)) return
    const inputs = Array.from(popup.current!.querySelectorAll('input'))
    const index = inputs.indexOf(e.target)
    const next = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: inputs.length - 1 }[e.key]
    if (next !== undefined) {
      e.preventDefault()
      inputs[next]?.focus()
    }
  }

  function group(label: string, items: Row[], project?: string) {
    return (
      <div key={JSON.stringify([project])} role="group" aria-label={label} className="rp-group">
        <div className="rp-heading" title={label}>
          {label}
        </div>
        {items.map((row) => {
          const checked = selected.has(row.key)
          return (
            <label key={row.key} title={row.title} className="rp-item">
              <input
                type="checkbox"
                checked={checked}
                aria-label={row.title}
                onChange={(event) => {
                  const next = new Map(selected)
                  if (checked) next.delete(row.key)
                  else next.set(row.key, row.ref)
                  // An unavailable row disappears when removed. Keep keyboard
                  // navigation in the list if other options remain.
                  if (!project) {
                    const inputs = Array.from(popup.current!.querySelectorAll('input'))
                    const index = inputs.indexOf(event.currentTarget)
                    const neighbor = inputs[index + 1] ?? inputs[index - 1]
                    neighbor?.focus()
                  }
                  onChange([...next.values()])
                }}
              />
              <span>
                {row.name}
                <small>{row.detail}</small>
              </span>
            </label>
          )
        })}
      </div>
    )
  }

  if (!available) return null
  const Icon = missing.length ? TriangleAlert : Target
  return (
    <div ref={root} className="run-picker" onKeyDown={keyboard}>
      <button
        type="button"
        className="rp-trigger"
        ref={trigger}
        aria-label="Filter by mission"
        aria-description={description}
        aria-expanded={expanded}
        aria-haspopup="dialog"
        aria-controls={expanded ? id : undefined}
        data-active={!!selected.size}
        title={description}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon size={15} aria-hidden="true" />
        <span>{summary}</span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {expanded && (
        <div className="rp-panel" id={id} ref={popup} role="dialog" aria-label="Filter by mission">
          <div className="rp-bar">
            <strong aria-live="polite">{selected.size ? selected.size + ' selected' : allMissions}</strong>
            <button
              type="button"
              disabled={!selected.size}
              onClick={() => {
                onChange([])
                close()
              }}
            >
              Clear
            </button>
            <button
              type="button"
              aria-label="Close mission filter"
              title="Close mission filter"
              onClick={close}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          <div className="rp-options">
            {missing.length > 0 && group('Unavailable', missing)}
            {groups.map(({ label, items, id }) => group(label, items, id))}
          </div>
          <div className="rp-note">
            {selected.size ? 'Clear to include work outside missions.' : 'Includes work outside missions.'}
          </div>
        </div>
      )}
    </div>
  )
}
