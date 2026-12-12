import { useMemo, useSyncExternalStore } from 'react'
import { parseTaskReceipt, type TaskReceipt } from './taskReceipt'
import type { Annotation, Viewport } from './annotations'
import type { Picture } from './pictures'
import { validatePreviewUrl } from './url'

export type ReproCheck = {
  id: string
  // Browser-local edit sequence. Absence is the original saved version.
  editVersion?: number
  annotation: Annotation
  // Older checks and unchanged annotations use the note itself as the steps.
  steps?: string
  worker: string
  expected: string
  actual: string
  before?: Picture
  result?: { status: 'pass' | 'fail'; at: number; actual: string; image?: Picture; receipt?: TaskReceipt }
  taskId?: string
  earlierTaskIds?: string[]
}

export const checkLimit = 40
export const checklistChanged = 'The checklist changed in another tab. Review it before continuing.'
export const viewports: Viewport[] = [
  { name: 'Desktop', width: 1280, height: 800 },
  { name: 'Tablet', width: 768, height: 1024 },
  { name: 'Mobile', width: 390, height: 844 },
]

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function filled(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !!value.trim()
}

// Newest first. Keep only local links, never copies of task text or images.
function priorIds(ids: unknown[], current?: string) {
  const prior = new Set<string>()
  for (const id of ids) {
    if (filled(id, 128) && id !== current) prior.add(id)
    if (prior.size === 4) break
  }
  return prior.size ? [...prior] : undefined
}

export function taskLinks(check: ReproCheck, taskId?: string) {
  return { taskId, earlierTaskIds: priorIds([check.taskId, ...(check.earlierTaskIds ?? [])], taskId) }
}

function integer(value: unknown, min: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

function parsePicture(value: unknown): Picture | undefined {
  if (!record(value)) return
  const { id, addedAt } = value
  if (!filled(id, 128) || !integer(addedAt, 1) || !Number.isFinite(new Date(addedAt).getTime())) return
  return { id, addedAt }
}

function parseAnnotation(value: unknown, relayHref: string): Annotation | undefined {
  if (!record(value)) return
  const { id, label, note, rect, viewport: size } = value
  if (!integer(id, 1) || !filled(label, 80) || !filled(note, 4000)) return
  if (!record(size) || !record(rect) || typeof value.url !== 'string') return
  const viewport = viewports.find(
    (v) => v.name === size.name && v.width === size.width && v.height === size.height,
  )
  if (!viewport) return
  const { x, y, width, height } = rect
  if (!integer(x, 0) || !integer(y, 0) || !integer(width, 1) || !integer(height, 1)) return
  if (x + width > viewport.width || y + height > viewport.height) return
  const target = validatePreviewUrl(value.url, relayHref)
  if ('error' in target || new URL(target.url).hostname === '[::1]') return
  return { id, label, note, rect: { x, y, width, height }, viewport, url: target.url }
}

function parseCheck(value: unknown, relayHref: string): ReproCheck | undefined {
  if (!record(value)) return
  const { id, worker, steps, expected, actual, result } = value
  if (!filled(id, 128) || (worker !== '' && !filled(worker, 128))) return
  if (!filled(expected, 2000) || !filled(actual, 2000)) return
  const annotation = parseAnnotation(value.annotation, relayHref)
  if (!annotation) return
  const check: ReproCheck = { id, worker, expected, actual, annotation }
  if (integer(value.editVersion, 1)) check.editVersion = value.editVersion
  if (filled(value.taskId, 128)) check.taskId = value.taskId
  if (Array.isArray(value.earlierTaskIds)) {
    const prior = priorIds(value.earlierTaskIds, check.taskId)
    if (prior) check.earlierTaskIds = prior
  }
  const before = parsePicture(value.before)
  if (before) check.before = before
  if (steps !== undefined) {
    if (!filled(steps, 4000)) return
    check.steps = steps
  }
  if (result !== undefined) {
    if (!record(result)) return
    const { status, at, actual: notes } = result
    if (status !== 'pass' && status !== 'fail') return
    if (!integer(at, 1) || !Number.isFinite(new Date(at).getTime())) return
    if (typeof notes !== 'string' || notes.length > 2000) return
    check.result = { status, at, actual: notes }
    const receipt = parseTaskReceipt(result.receipt)
    if (receipt?.check === check.id) check.result.receipt = receipt
    const image = parsePicture(result.image)
    if (image) check.result.image = image
  }
  return check
}

function readChecks(text: string, relayHref: string) {
  if (!text) return []
  let stored: unknown
  try {
    stored = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(stored)) return []
  const checks = new Map<string, ReproCheck>()
  const conflicted = new Set<string>()
  for (const entry of stored) {
    if (!record(entry) || !filled(entry.id, 128)) continue
    if (checks.size >= checkLimit && !checks.has(entry.id)) continue
    const check = parseCheck(entry, relayHref)
    if (!check || conflicted.has(check.id)) continue
    const prior = checks.get(check.id)
    if (!prior) checks.set(check.id, check)
    else if (JSON.stringify(prior) !== JSON.stringify(check)) {
      // Two incompatible definitions cannot authorize a task link.
      conflicted.add(check.id)
      checks.delete(check.id)
    }
  }
  return [...checks.values()]
}

// A failed write must remember the durable version it was based on, even if
// Preview closes and a different tab edits the checklist before we reopen it.
const pending = new Map<string, { base: string; text: string }>()
const listeners = new Set<() => void>()

function subscribe(refresh: () => void) {
  listeners.add(refresh)
  window.addEventListener('storage', refresh)
  return () => {
    listeners.delete(refresh)
    window.removeEventListener('storage', refresh)
  }
}

function durable(key: string) {
  try {
    return localStorage.getItem(key) ?? ''
  } catch {
    return undefined
  }
}

function persist(key: string, value: string) {
  try {
    if (value) localStorage.setItem(key, value)
    else localStorage.removeItem(key)
    return durable(key) === value
  } catch {
    return false
  }
}

export function useReproChecks(project: string) {
  const key = 'relay:preview:checks:' + project
  // A temporary edit masks the saved text, but edits in other tabs must
  // still refresh the UI so they can invalidate a local verdict.
  const saved = useSyncExternalStore(subscribe, () => durable(key))
  const local = useSyncExternalStore(subscribe, () => pending.get(key))
  const text = local?.text ?? saved ?? ''
  const base = local?.base ?? text
  const checks = useMemo(() => readChecks(text, window.location.href), [text])

  // Serialize the last read and write across tabs. A restricted browser can
  // deny locks along with storage, so retain the guarded in-memory fallback.
  async function withLock(write: () => void) {
    let started = false
    try {
      if (navigator.locks)
        return await navigator.locks.request(key, () => {
          started = true
          write()
        })
    } catch (error) {
      if (started) throw error
    }
    write()
  }

  // The local object identifies this exact fallback. A storage event or a
  // render from another pane can still be queued when an image write finishes.
  function matches(saved: string | undefined) {
    return pending.get(key) === local && (saved === undefined ? !!local || !text : saved === base)
  }

  // True saves the full record, 'fallback' saves text without the new image,
  // false keeps a session-only edit and undefined leaves a stale write untouched.
  function write(list: ReproCheck[], fallback?: ReproCheck[]): boolean | 'fallback' | undefined {
    const saved = durable(key)
    if (!matches(saved)) return
    let value = list.length ? JSON.stringify(list) : ''
    let result: boolean | 'fallback' = saved !== undefined && persist(key, value)
    if (!result && fallback) {
      // A smaller version without the new image may still fit. Never publish
      // a temporary reference to a blob the caller is about to discard.
      value = JSON.stringify(fallback)
      const latest = durable(key)
      if (!matches(latest)) return
      if (latest !== undefined && persist(key, value)) result = 'fallback'
    }
    if (result) pending.delete(key)
    else pending.set(key, { base, text: value })
    listeners.forEach((refresh) => refresh())
    return result
  }

  function save(check: ReproCheck, fallback?: ReproCheck) {
    const next = parseCheck(check, window.location.href)
    const backup = fallback && parseCheck(fallback, window.location.href)
    if (!next || (fallback && backup?.id !== next.id)) return
    const index = checks.findIndex((c) => c.id === next.id)
    if (index < 0 && checks.length >= checkLimit) return
    // A second tab can edit and restore the same text before this tab even
    // receives the first storage event. Pin consent to the individual write.
    const editVersion = (checks[index]?.editVersion ?? 0) + 1
    if (!Number.isSafeInteger(editVersion)) return
    function updated(item: ReproCheck) {
      return index < 0
        ? [item, ...checks]
        : checks.map((c, i) => (i === index ? { ...item, editVersion } : c))
    }
    return write(updated(next), backup && updated(backup))
  }

  function remove(id: string) {
    return write(checks.filter((c) => c.id !== id)) === true
  }

  function current() {
    return matches(durable(key))
  }

  return { checks, temporary: !!local, save, remove, current, withLock }
}

export function checkContext({ annotation, steps, expected, actual, result }: ReproCheck): string {
  const { label, note, url, viewport, rect } = annotation
  const { x, y, width, height } = rect
  const sections = [
    `Preview check · ${label.trim()}`,
    `Open ${url}\n${viewport.name} · ${viewport.width} × ${viewport.height} px\n` +
      `Area · x=${x}, y=${y}, width=${width}, height=${height} (CSS pixels from top left)`,
    ...(steps ? [`Annotation note\n${note.trim()}`] : []),
    `Steps to reproduce\n${(steps ?? note).trim()}`,
    `Expected\n${expected.trim()}`,
    `Actual\n${actual.trim()}`,
  ]
  if (result) {
    const heading = `Previous manual result · ${result.status.toUpperCase()} · ${new Date(result.at).toISOString()}`
    sections.push([heading, result.actual.trim()].filter(Boolean).join('\n'))
    sections.push('The preview URL does not verify which revision was running.')
  }
  return sections.join('\n\n')
}
