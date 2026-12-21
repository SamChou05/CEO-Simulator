import type { Prefs, ProjectView, SavedView } from './preferences'

export const shortcutLimit = 4

// Controls such as the shortcut editor pass a copy of the rendered map.
// Reapply just their edits to storage, including explicit undefined clears.
export function changes<T extends object>(from: T, patch: Partial<T>): Partial<T> {
  const result: Partial<T> = {}
  for (const key of Object.keys(patch) as (keyof T)[]) {
    if (patch[key] !== from[key]) result[key] = patch[key]
  }
  return result
}

function membership(current: string[] = [], before: string[] = [], edited: string[]) {
  const previous = new Set(before)
  const wanted = new Set(edited)
  const merged = new Set(current.filter((id) => !previous.has(id) || wanted.has(id)))
  for (const id of edited) if (!previous.has(id)) merged.add(id)
  return [...merged]
}

// Pins determine membership. A custom order can only arrange those IDs.
// Append newly pinned chats in pin order, including changes from other tabs.
export function normalizePinOrder(view: ProjectView) {
  const { pinOrder, pins } = view
  if (pinOrder === undefined) return
  if (
    !Array.isArray(pinOrder) ||
    !pinOrder.every((id) => typeof id === 'string' && !!id.trim()) ||
    new Set(pinOrder).size !== pinOrder.length
  ) {
    delete view.pinOrder
    return
  }
  const remaining = new Set(pins)
  const kept = pinOrder.filter((id) => remaining.delete(id))
  if (kept.length) view.pinOrder = [...kept, ...remaining]
  else delete view.pinOrder
}

function saved(current: SavedView[], before: SavedView[], edited: SavedView[]) {
  const old = new Map(before.map((view) => [view.id, view]))
  const next = new Map(edited.map((view) => [view.id, view]))
  const merged = new Map(current.map((view) => [view.id, view]))
  for (const id of old.keys()) if (!next.has(id)) merged.delete(id)
  for (const view of edited) {
    // A stale edit cannot bring back a view another tab already deleted.
    if (!old.has(view.id) || (merged.has(view.id) && old.get(view.id) !== view)) merged.set(view.id, view)
  }
  return [...merged.values()]
}

function project(current: ProjectView = {}, before: ProjectView = {}, edited: ProjectView, direct: boolean) {
  // view() already sends a targeted patch. A second call in the same handler
  // can explicitly clear a value that wasn't present in the rendered state.
  const delta = direct ? { ...edited } : changes(before, edited)
  if (delta.pins) delta.pins = membership(current.pins, before.pins, delta.pins)
  if (
    Object.hasOwn(delta, 'pinOrder') &&
    JSON.stringify(current.pinOrder) !== JSON.stringify(before.pinOrder)
  )
    delete delta.pinOrder
  // Keep an intentional reorder unless a concurrent edit has changed the
  // list. In that case rebase just the additions and removals onto it.
  if (delta.shortcuts && JSON.stringify(current.shortcuts) !== JSON.stringify(before.shortcuts))
    delta.shortcuts = membership(current.shortcuts, before.shortcuts, delta.shortcuts).slice(0, shortcutLimit)
  if (delta.hiddenLayers)
    delta.hiddenLayers = membership(current.hiddenLayers, before.hiddenLayers, delta.hiddenLayers)
  const next = { ...current, ...delta }
  normalizePinOrder(next)
  return next
}

export function mergePreferences(latest: Prefs, before: Prefs, patch: Partial<Prefs>, direct = false): Prefs {
  const { savedViews, keys, projectViews, ...fields } = patch
  // Reset workspace carries the rendered layout flags and collections through.
  if (projectViews === before.projectViews) {
    if (fields.sidebar === before.sidebar) delete fields.sidebar
    if (fields.feed === before.feed) delete fields.feed
  }
  if (fields.foldedGroups)
    fields.foldedGroups = membership(latest.foldedGroups, before.foldedGroups, fields.foldedGroups)
  const result = { ...latest, ...fields }
  if (keys && keys !== before.keys)
    result.keys = Object.keys(keys).length ? { ...latest.keys, ...changes(before.keys, keys) } : {}
  if (savedViews && savedViews !== before.savedViews)
    result.savedViews = saved(latest.savedViews, before.savedViews, savedViews)
  if (projectViews && projectViews !== before.projectViews) {
    const entries = Object.entries(projectViews)
      .filter(([id, edited]) => edited !== before.projectViews[id])
      .map(([id, edited]) => [id, project(latest.projectViews[id], before.projectViews[id], edited, direct)])
    result.projectViews = { ...latest.projectViews, ...Object.fromEntries(entries) }
  }
  return result
}
