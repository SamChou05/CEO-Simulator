import { useMemo } from 'react'
import { useLocalText } from '../localDrafts'
import type { Annotation, Viewport } from './annotations'
import type { Picture } from './pictures'
import { validatePreviewUrl } from './url'

export type ReproCheck = {
  id: string
  annotation: Annotation
  // Older checks and unchanged annotations use the note itself as the steps.
  steps?: string
  worker: string
  expected: string
  actual: string
  before?: Picture
  result?: { status: 'pass' | 'fail'; at: number; actual: string; image?: Picture }
  taskId?: string
}

export const checkLimit = 40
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
  if (filled(value.taskId, 128)) check.taskId = value.taskId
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
  for (const entry of stored) {
    const check = parseCheck(entry, relayHref)
    if (check && !checks.has(check.id)) checks.set(check.id, check)
    if (checks.size === checkLimit) break
  }
  return [...checks.values()]
}

export function useReproChecks(project: string) {
  const key = 'relay:preview:checks:' + project
  const { text, setText, temporary } = useLocalText(key)
  const checks = useMemo(() => readChecks(text, window.location.href), [text])

  // A storage event can still be queued when an image write finishes.
  function stored(value: string) {
    try {
      return (localStorage.getItem(key) ?? '') === value
    } catch {
      return false
    }
  }

  function write(list: ReproCheck[]) {
    const value = list.length ? JSON.stringify(list) : ''
    setText(value)
    return stored(value)
  }

  function save(check: ReproCheck) {
    const next = parseCheck(check, window.location.href)
    if (!next) return false
    if (checks.some((c) => c.id === next.id)) {
      return write(checks.map((c) => (c.id === next.id ? next : c)))
    } else if (checks.length < checkLimit) {
      return write([next, ...checks])
    }
    return false
  }

  function remove(id: string) {
    return write(checks.filter((c) => c.id !== id))
  }

  function current() {
    try {
      return temporary || (localStorage.getItem(key) ?? '') === text
    } catch {
      return !text // A new check can still use the session-only fallback.
    }
  }

  return { checks, temporary, save, remove, current }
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
    const heading = `Latest manual result · ${result.status.toUpperCase()} · ${new Date(result.at).toISOString()}`
    sections.push([heading, result.actual.trim()].filter(Boolean).join('\n'))
  }
  return sections.join('\n\n')
}
