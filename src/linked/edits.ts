import type { Fields, Item } from './model'

export type Edit = { key: string; item: string; base: number; at: number; values: Fields }
export const editPrefix = 'relay:linked-edit:v1:'
export const fieldKeys = ['title', 'date', 'status', 'owner', 'body'] as const

export function fields(item: Item): Fields {
  const { title, date, status, owner, body } = item
  return { title, date, status, owner, body }
}

export function readEdits(project: string): Edit[] {
  const prefix = editPrefix + project + ':'
  const found: Edit[] = []
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key?.startsWith(prefix)) continue
    const raw = localStorage.getItem(key)
    if (!raw) continue
    let edit: Edit
    try {
      edit = JSON.parse(raw)
    } catch {
      continue
    }
    if (
      edit?.key === key &&
      typeof edit.item === 'string' &&
      Number.isSafeInteger(edit.base) &&
      edit.base > 0 &&
      Number.isSafeInteger(edit.at) &&
      edit.at > 0 &&
      edit.at < 8.64e15 &&
      fieldKeys.every((k) => typeof edit.values?.[k] === 'string')
    )
      found.push(edit)
  }
  return found.sort((a, b) => b.at - a.at)
}

// A copied window can branch off the same unfinished edit. Retire only
// the exact snapshot we read, never a newer edit in the other window.
export function forgetEdit(edit: Edit) {
  if (localStorage.getItem(edit.key) === JSON.stringify(edit)) localStorage.removeItem(edit.key)
}

export function saveEdit(project: string, item: string, base: number, values: Fields, previous?: Edit): Edit {
  const key = editPrefix + project + ':' + crypto.randomUUID()
  const edit = { key, item, base, values, at: Date.now() }
  localStorage.setItem(key, JSON.stringify(edit))
  if (previous) {
    try {
      forgetEdit(previous)
    } catch {
      /* The prior copy remains recoverable. */
    }
  }
  return edit
}
