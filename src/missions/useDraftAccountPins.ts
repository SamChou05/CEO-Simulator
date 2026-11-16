import { useLayoutEffect, useRef } from 'react'
import { uniqueById } from '../records'
import type { Project, Worker } from '../types'
import { stageLimit, type Plan } from './plan'
import { useMissionDraft } from './useMissionDraft'

export function accountPinKey(project: string, step: string, owner: Worker) {
  return JSON.stringify([project, step, owner.id, owner.accountId ?? 'default'])
}

function bindings(p: Project, plan: Plan) {
  const owners = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  const keys = new Set<string>()
  for (const step of plan.steps) {
    const owner = owners.get(step.worker)
    if (owner && !owner.archived) keys.add(accountPinKey(p.id, step.id, owner))
  }
  return keys
}

function read(text: string, run: string): string[] {
  if (!text) return []
  try {
    const saved = JSON.parse(text)
    if (saved?.missionId === run && Array.isArray(saved.pins) && saved.pins.length <= stageLimit)
      return saved.pins.filter((key: unknown) => typeof key === 'string')
  } catch {
    // Invalid preferences must not prevent opening or launching a draft.
  }
  return []
}

// A pin is local display state. Keep it outside the plan so pinning cannot
// rotate the launch ID, invalidate a review or enter a portable workflow.
export function useDraftAccountPins(
  p: Project,
  slot: string,
  plan: Plan,
  draft: ReturnType<typeof useMissionDraft>,
  disabled: boolean,
) {
  const store = useMissionDraft('relay:missions:account-pins:v1:' + slot, draft.scratch)
  const valid = bindings(p, plan)
  const saved = read(store.text, plan.missionId)
  const pinned = [...valid].filter((key) => saved.includes(key))
  function write(run: string, pins: string[]) {
    return store.setText(pins.length ? JSON.stringify({ missionId: run, pins }) : '', draft.temporary)
  }

  // A different tab can have a newer account snapshot. Retire a pin on
  // initial load or a binding change we observed, never just because an
  // unfamiliar preference arrived via a storage event.
  const observed = useRef<Set<string> | undefined>(undefined)
  useLayoutEffect(() => {
    if (disabled || p.activityStale) return
    const previous = observed.current
    observed.current = valid
    if (saved.length === pinned.length || !draft.current()) return
    const keep = saved.filter((key) => valid.has(key) || (previous && !previous.has(key)))
    if (keep.length !== saved.length) write(plan.missionId, keep)
  })
  const conflict = saved.length !== pinned.length

  function toggle(key: string) {
    if (disabled || conflict || !valid.has(key)) return false
    const next = pinned.includes(key) ? pinned.filter((item) => item !== key) : [...pinned, key]
    return write(plan.missionId, next)
  }
  function carry(next?: Plan, replacing = false) {
    if (!saved.length) return
    // Editing creates a fresh run ID. Replacing a plan can even reuse its
    // original stage IDs (Restore proposal), so don't match those by ID.
    if (!next || replacing) return write(plan.missionId, [])
    // Only carry unchanged stage/owner pairs. An account seen only by
    // another tab stays dormant until the local project also matches.
    const owners = new Map(next.steps.map((step) => [step.id, step.worker]))
    const keep = saved.filter((key) => {
      try {
        const [project, step, owner, account] = JSON.parse(key)
        return project === p.id && owners.get(step) === owner && typeof account === 'string'
      } catch {
        return false
      }
    })
    return write(next.missionId, keep)
  }
  return {
    pinned,
    toggle,
    carry,
    conflict,
    current: store.current,
    // A fresh explicit pin edit must still be able to replace a torn write.
    currentForSwitch: () => store.currentWithCopy(plan.missionId),
    temporary: store.temporary || draft.temporary,
  }
}
