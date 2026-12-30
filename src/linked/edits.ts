import { draftTransactions } from './draftTransactions'
import type { Fields, Item } from './model'

export type Edit = {
  key: string
  item: string
  base: number
  at: number
  values: Fields
  // Keep the old value only for fields the author changed. Older drafts
  // without this information require a choice for every difference.
  originals?: Partial<Fields>
}
export const editPrefix = 'relay:linked-edit:v1:'
const currentPrefix = 'relay:linked-edit:v2:'
const transact = draftTransactions('edits')
export const fieldKeys = ['title', 'date', 'status', 'owner', 'body'] as const

export function fields(item: Item): Fields {
  const { title, date, status, owner, body } = item
  return { title, date, status, owner, body }
}

function valid(edit: Edit, key: string) {
  return (
    edit?.key === key &&
    typeof edit.item === 'string' &&
    Number.isSafeInteger(edit.base) &&
    edit.base > 0 &&
    Number.isSafeInteger(edit.at) &&
    edit.at > 0 &&
    edit.at < 8.64e15 &&
    fieldKeys.every((k) => typeof edit.values?.[k] === 'string')
  )
}

export async function readEdits(project: string) {
  const prefix = currentPrefix + project + ':'
  const old = editPrefix + project + ':'
  const found: Edit[] = []
  const retired = new Map<string, number>()
  const cleanup = new Map<string, string>()
  await transact('readonly', (table) => {
    for (const start of [prefix, old]) {
      const request = table.openCursor(IDBKeyRange.bound(start, start + '\uffff'))
      request.onsuccess = () => {
        const row = request.result
        if (!row) return
        const key = String(row.key)
        if (row.value?.retired) retired.set(key, row.value.retired)
        else if (valid(row.value, key)) found.push(row.value)
        row.continue()
      }
    }
  })
  // v1 keys are immutable. An interrupted cleanup must never resurrect
  // the old text once its replacement or deletion has committed.
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key?.startsWith(old)) continue
    const raw = localStorage.getItem(key)
    if (!raw) continue
    try {
      const edit = JSON.parse(raw)
      if (!valid(edit, key)) continue
      if (retired.get(key) === edit.at) cleanup.set(key, raw)
      else found.push(edit)
    } catch {}
  }
  // Cleanup can fail independently of the committed move. A retry only
  // removes the same legacy bytes, never writes another replacement.
  let cleanupFailed = false
  for (const [key, raw] of cleanup) {
    try {
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key)
    } catch {
      cleanupFailed = true
    }
  }
  return { edits: found.sort((a, b) => b.at - a.at), cleanupFailed }
}

// A newer draft for the same item cannot stand in for the exact copy
// displayed by this window. Legacy edits also need the retirement check.
export async function hasEdit(project: string, copy: Edit) {
  if (copy.key.startsWith(editPrefix)) {
    const { edits } = await readEdits(project)
    return edits.some((edit) => edit.key === copy.key && edit.at === copy.at)
  }
  let present = false
  await transact('readonly', (table) => {
    const request = table.getKey(copy.key)
    request.onsuccess = () => {
      present = request.result === copy.key
    }
  })
  return present
}

// Each edit gets a new immutable key. Two windows editing the same snapshot
// can retire that exact snapshot without deleting each other's newer copy.
export async function replaceEdit(previous?: Edit, next?: Edit) {
  if (!previous && !next) return
  const legacy = previous?.key.startsWith(editPrefix)
  await transact('readwrite', (table) => {
    if (next) table.add(next, next.key)
    if (previous) {
      if (legacy) table.put({ retired: previous.at }, previous.key)
      else table.delete(previous.key)
    }
  })
}

export function draftBase(item: Item, draft?: Edit): Fields | undefined {
  if (!draft || draft.base === item.revision) return fields(item)
  const original = draft.originals
  if (!original || typeof original !== 'object' || Array.isArray(original)) return
  const result = { ...draft.values }
  for (const key of fieldKeys) {
    if (!Object.hasOwn(original, key)) continue
    const value = original[key]
    if (typeof value !== 'string') return
    result[key] = value
  }
  return result
}

export function newEdit(project: string, item: string, base: number, values: Fields, initial?: Fields): Edit {
  const key = currentPrefix + project + ':' + crypto.randomUUID()
  const edit: Edit = { key, item, base, values, at: Date.now() }
  if (initial) {
    edit.originals = {}
    for (const key of fieldKeys) if (initial[key] !== values[key]) edit.originals[key] = initial[key]
  }
  return edit
}
