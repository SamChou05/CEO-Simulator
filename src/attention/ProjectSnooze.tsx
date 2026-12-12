import { useState, useSyncExternalStore } from 'react'
import { AlarmClock, BellRing } from 'lucide-react'
import type { Project } from '../types'
import type { Change } from './catchup.mjs'
import { projectLabel, stamp } from './Review'
import { threadKey } from './signals.mjs'
import { useWakeAt, type AttentionState } from './useAttention'

// Each project owns one timestamp. A failed write or concurrent edit in
// another repository must never replace its timer.
const prefix = 'relay:attention:project:v1:'
const storageKey = (p: Project) => prefix + JSON.stringify([!!p.demo, p.id])
const temporary = new Map<string, number>()
const changes = new EventTarget()

function subscribe(refresh: () => void) {
  const sync = (event: StorageEvent) => {
    if (event.key !== null && !event.key.startsWith(prefix)) return
    if (event.key === null) temporary.clear()
    else temporary.delete(event.key)
    refresh()
  }
  window.addEventListener('storage', sync)
  changes.addEventListener('change', refresh)
  return () => {
    window.removeEventListener('storage', sync)
    changes.removeEventListener('change', refresh)
  }
}

function read(key: string) {
  if (temporary.has(key)) return temporary.get(key)!
  try {
    const raw = localStorage.getItem(key)
    return raw && /^\d{1,15}$/.test(raw) ? Number(raw) : 0
  } catch {
    return 0
  }
}

function valid(until: number, now: number) {
  return until > now && until <= now + 86_400_000
}

export function useProjectSnoozes(projects: Project[], focus: AttentionState) {
  // Use a stable primitive snapshot for a variable number of projects.
  const keys = projects.map(storageKey)
  const snapshot = useSyncExternalStore(subscribe, () => JSON.stringify(keys.map(read)))
  const values: number[] = JSON.parse(snapshot)
  const live = new Map<string, number>()
  const names = new Map<string, number>()
  const now = Date.now()
  projects.forEach((p, i) => {
    if (valid(values[i], now)) live.set(p.id, values[i])
    names.set(p.name, (names.get(p.name) ?? 0) + 1)
  })
  const label = (p: Project) => projectLabel(p) + (names.get(p.name)! > 1 ? ' · ' + (p.cwd || p.id) : '')
  const until = (p: Project) => live.get(p.id)
  const active = projects.filter(until).sort((a, b) => until(a)! - until(b)!)
  useWakeAt(active.length ? until(active[0])! : Infinity)

  function change(p: Project, minutes?: number) {
    const key = storageKey(p)
    // A click can precede a storage event. Never remove a newer timer.
    if (read(key) === values[projects.indexOf(p)]) {
      const end = minutes ? Date.now() + minutes * 60_000 : 0
      try {
        if (end) localStorage.setItem(key, String(end))
        else localStorage.removeItem(key)
        temporary.delete(key)
      } catch {
        temporary.set(key, end)
      }
    }
    changes.dispatchEvent(new Event('change'))
  }

  // Only worker results and findings are routine. Do not put project timers
  // in focus.quiet, which removes whole threads from navigation.
  const routine = new Set<string>()
  for (const p of active) {
    for (const w of p.workers) {
      if (!w.run && !focus.reason(p, w)) routine.add(threadKey(p, w.id))
    }
    for (const task of p.tasks) {
      if (task.status === 'working' || task.delegatedWait || task.checkReason)
        routine.delete(threadKey(p, task.worker))
    }
    for (const m of p.messages) {
      if (m.dismissed || m.state === 'acted') continue
      routine.delete(threadKey(p, m.to))
      if (m.from) routine.delete(threadKey(p, m.from))
    }
  }
  const hidden = (row: Change) =>
    (row.kind === 'result' || row.kind === 'finding') &&
    !!row.worker &&
    routine.has(threadKey(row.project, row.worker))
  return {
    active,
    label,
    until,
    change,
    hidden,
    temporary: keys.some((k) => temporary.has(k)),
    revision: JSON.stringify([...live]),
  }
}

export type ProjectSnoozes = ReturnType<typeof useProjectSnoozes>

export function ProjectSnooze({
  projects,
  initial,
  minutes,
  snooze,
}: {
  projects: Project[]
  initial: Project
  minutes: number
  snooze: ProjectSnoozes
}) {
  const [selected, setSelected] = useState(initial.id)
  const p = projects.find((p) => p.id === selected) ?? projects[0]
  if (!p) return null
  const end = snooze.until(p)
  const label = snooze.label(p)
  return (
    <section className="ac-project-snooze ac-line" aria-label="Project progress">
      <div className="ac-grow">
        <strong>Project progress</strong>
        <p className="ac-muted">
          Snooze routine agent results and findings in Catch up. Messages and alerts stay visible.
        </p>
      </div>
      <div className="ac-line">
        {projects.length > 1 ? (
          <select
            aria-label="Project for snooze"
            title={p.cwd || label}
            value={p.id}
            onChange={(event) => setSelected(event.target.value)}
          >
            {projects.map((project) => (
              <option key={project.id} value={project.id}>
                {snooze.label(project)}
                {snooze.until(project) ? ' · Snoozed' : ''}
              </option>
            ))}
          </select>
        ) : (
          <strong className="ac-clip" title={label}>
            {label}
          </strong>
        )}
        <button className="btn" type="button" onClick={() => snooze.change(p, end ? undefined : minutes)}>
          {end ? <BellRing size={14} /> : <AlarmClock size={14} />}
          {end ? 'Resume progress' : 'Snooze progress'}
        </button>
      </div>
      {end && <p role="status">Progress snoozed until {stamp(end)}</p>}
    </section>
  )
}
