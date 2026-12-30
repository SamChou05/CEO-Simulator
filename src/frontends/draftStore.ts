export type DraftField = { key: string; label: string; kind: string; value: string; checked?: boolean }
export type AppDraft = {
  id: string
  app: string
  stamp: number
  preview: boolean
  updated: number
  fields: DraftField[]
  reviewed?: true
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const maxValueLength = 128 * 1024
const customPrefix = 'custom-'
const codingPrefix = 'coding:'

function draftPrefix(space: string) {
  if (
    space === 'coding:demo' ||
    space === 'today' ||
    space === 'content' ||
    space === 'operations' ||
    (typeof space === 'string' &&
      ((space.startsWith(customPrefix) && uuid.test(space.slice(customPrefix.length))) ||
        (space.startsWith(codingPrefix) && uuid.test(space.slice(codingPrefix.length)))))
  )
    return 'relay:frontend-draft:1:' + space + ':'
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function timestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function validatedDraft(input: unknown): AppDraft | undefined {
  if (!record(input)) return
  const { id, app, stamp, preview, updated, fields } = input
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof app !== 'string' ||
    !timestamp(stamp) ||
    typeof preview !== 'boolean' ||
    preview !== (stamp === 0) ||
    !timestamp(updated) ||
    (Object.hasOwn(input, 'reviewed') && input.reviewed !== true) ||
    !Array.isArray(fields)
  )
    return
  const savedFields: DraftField[] = []
  for (const field of fields) {
    if (!record(field)) return
    const { key, label, kind, value, checked } = field
    if (
      typeof key !== 'string' ||
      typeof label !== 'string' ||
      typeof kind !== 'string' ||
      typeof value !== 'string' ||
      value.length > maxValueLength ||
      (checked !== undefined && typeof checked !== 'boolean')
    )
      return
    savedFields.push({ key, label, kind, value, ...(checked === undefined ? {} : { checked }) })
  }
  return {
    id,
    app,
    stamp,
    preview,
    updated,
    fields: savedFields,
    ...(input.reviewed === true ? { reviewed: true as const } : {}),
  }
}

function readDraft(raw: string | null) {
  if (raw === null) return
  try {
    return validatedDraft(JSON.parse(raw))
  } catch {
    // Leave unreadable storage entries intact.
  }
}

// Older builds only read prefix + uuid. They must never treat a reviewed
// entry as an ordinary field draft that can enable automatic session saving.
function storageKey(prefix: string, draft: AppDraft) {
  return prefix + (draft.reviewed ? 'reviewed:' : '') + draft.id
}

export function writeDraft(space: string, draft: AppDraft): boolean {
  const prefix = draftPrefix(space)
  if (!prefix) return false
  try {
    const saved = validatedDraft(draft)
    if (!saved) return false
    if (
      localStorage.getItem(prefix + 'reviewed:' + saved.id) !== null ||
      (saved.reviewed && localStorage.getItem(prefix + saved.id) !== null)
    )
      return false
    localStorage.setItem(storageKey(prefix, saved), JSON.stringify(saved))
    return true
  } catch {
    // A failed setItem leaves the prior value at this key intact.
    return false
  }
}

export function getDraft(space: string, id: string): AppDraft | undefined {
  const prefix = draftPrefix(space)
  if (!prefix || typeof id !== 'string' || !uuid.test(id)) return
  try {
    for (const key of [prefix + id, prefix + 'reviewed:' + id]) {
      const saved = readDraft(localStorage.getItem(key))
      if (saved && saved.id === id && storageKey(prefix, saved) === key) return saved
    }
  } catch {
    // Storage can be unavailable even when reading a single draft.
  }
}

export function listDrafts(space: string): AppDraft[] {
  const prefix = draftPrefix(space)
  if (!prefix) return []
  const drafts = new Map<string, AppDraft>()
  try {
    const storage = localStorage
    const length = storage.length
    for (let i = 0; i < length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(prefix)) continue
      const saved = readDraft(storage.getItem(key))
      if (saved && key === storageKey(prefix, saved)) drafts.set(saved.id, saved)
    }
  } catch {
    // Browser storage can be unavailable. Keep any drafts already read.
  }
  return [...drafts.values()].sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
}

export function deleteDraft(space: string, draft: AppDraft): boolean {
  const prefix = draftPrefix(space)
  if (!prefix) return false
  try {
    const expected = validatedDraft(draft)
    if (!expected) return false
    const key = storageKey(prefix, expected)
    const revision = JSON.stringify(expected)
    const storage = localStorage
    const raw = storage.getItem(key)
    // Compare the full revision because edits can share a timestamp.
    if (raw !== revision && JSON.stringify(readDraft(raw)) !== revision) return false
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}
