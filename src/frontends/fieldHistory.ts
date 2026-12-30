import { protectWork } from '../protectWork'
// Only user-edited controls enter this history. Never persist the guest tree,
// handler responses or events that could invoke an action.
import { useEffect, useState } from 'react'
import { deleteDraft, getDraft, listDrafts, writeDraft, type AppDraft, type DraftField } from './draftStore'
import type { DraftControl } from './draftFields'

const temporary = new Map<string, Map<string, AppDraft>>()
const changes = new EventTarget()

export function localHistory(space: string) {
  const fallback = temporary.get(space)
  const drafts = listDrafts(space).filter((d) => !fallback?.has(d.id))
  if (fallback?.size) drafts.push(...fallback.values())
  return drafts.sort((a, b) => b.updated - a.updated)
}

export function onlyInMemory(space: string, id: string) {
  return !!temporary.get(space)?.has(id)
}

const protect = protectWork()

function refresh(space: string, draft?: AppDraft) {
  // Tab-only field drafts outlive their renderer, including while working
  // in another project. Keep the warning until every such copy is resolved.
  protect([...temporary.values()].some((drafts) => drafts.size))
  changes.dispatchEvent(new CustomEvent(space, { detail: draft }))
}

export function useFieldHistory(space: string) {
  const [history, setHistory] = useState(() => localHistory(space))
  useEffect(() => {
    const update = (event?: Event) => {
      if (
        event instanceof StorageEvent &&
        event.key &&
        !event.key.startsWith('relay:frontend-draft:1:' + space + ':')
      )
        return
      const draft = event instanceof CustomEvent ? (event.detail as AppDraft) : undefined
      if (draft) setHistory((old) => [draft, ...old.filter((d) => d.id !== draft.id)])
      else setHistory(localHistory(space))
    }
    changes.addEventListener(space, update)
    window.addEventListener('storage', update)
    update()
    return () => {
      changes.removeEventListener(space, update)
      window.removeEventListener('storage', update)
    }
  }, [space])
  return history
}

export function removeDraft(space: string, draft: AppDraft) {
  const fallback = temporary.get(space)
  if (fallback?.has(draft.id)) {
    if (fallback.get(draft.id) !== draft) return false
    fallback.delete(draft.id)
  } else if (!deleteDraft(space, draft)) return false
  refresh(space)
  return true
}

export function retryDraft(space: string, draft: AppDraft) {
  const memory = temporary.get(space)
  if (draft.reviewed || memory?.get(draft.id) !== draft || !writeDraft(space, draft)) return false
  memory.delete(draft.id)
  refresh(space)
  return true
}

// A reviewed field can contain data derived from a prior approved action.
// Write a new immutable copy. The next edit remains in memory in a new draft.
export function keepReviewedFields(space: string, draft: AppDraft) {
  const memory = temporary.get(space)
  if (!draft.reviewed || memory?.get(draft.id) !== draft) return
  const copy = { ...draft, id: crypto.randomUUID(), updated: Math.max(Date.now(), draft.updated) }
  if (!writeDraft(space, copy)) return
  memory.delete(draft.id)
  refresh(space)
  return copy
}

// A new canvas (including another window) starts a separate draft. After a
// button action, a reused input can represent a different record entirely.
export function fieldRecorder(space: string, app: string, privateMode = false) {
  let current: AppDraft | undefined
  let lastUpdate = 0
  let pending: AppDraft[] = []
  function separate() {
    current = undefined
    pending = []
  }
  function record(
    control: DraftControl,
    value: string,
    checked: boolean | undefined,
    preview: boolean,
    stamp: number,
  ) {
    if (current && !available(current)) separate()
    const { key, label, kind } = control
    const field: DraftField = {
      key,
      label,
      kind,
      value,
      ...(kind === 'checkbox' ? { checked: !!checked } : {}),
    }
    // A picker can switch between records that use the exact same form.
    // Keep the old copy and carry only unchanged edits into the new one.
    const switching = kind === 'select' || kind === 'checkbox'
    const prior = switching ? current : undefined
    if (prior) {
      // Several controls may be edited before the worker answers the first.
      pending.push(prior)
      current = undefined
    }
    const fields = current?.fields.slice() ?? []
    const index = fields.findIndex((f) => f.key === key)
    if (index === -1) fields.push(field)
    else fields[index] = field
    const draft: AppDraft = {
      app,
      id: current?.id ?? crypto.randomUUID(),
      updated: Math.max(Date.now(), lastUpdate + 1),
      stamp,
      preview,
      fields,
      ...(privateMode ? { reviewed: true as const } : {}),
    }
    const recordedId = persist(draft)
    if (!prior) return
    return (controls: DraftControl[]) => {
      if (current?.id !== recordedId || !available(current)) return
      const candidates = new Map<string, DraftField>()
      for (const previous of pending)
        if (available(previous)) {
          for (const field of previous.fields) candidates.set(field.key, field)
        }
      pending = []
      for (const field of current.fields) candidates.delete(field.key)
      const retained = [...candidates.values()].filter((old) => {
        const result = controls.find((c) => c.key === old.key && c.kind === old.kind)
        return (
          result && (old.kind === 'checkbox' ? old.checked === result.checked : old.value === result.value)
        )
      })
      if (retained.length)
        persist({
          ...current,
          updated: Math.max(Date.now(), lastUpdate + 1),
          fields: [...retained, ...current.fields],
        })
    }
  }
  function available(draft: AppDraft) {
    const memory = temporary.get(space)?.get(draft.id)
    if (memory) return memory === draft
    const saved = getDraft(space, draft.id)
    return (
      saved?.updated === draft.updated &&
      saved.reviewed === draft.reviewed &&
      saved.app === draft.app &&
      saved.stamp === draft.stamp &&
      JSON.stringify(saved.fields) === JSON.stringify(draft.fields)
    )
  }
  function persist(draft: AppDraft) {
    lastUpdate = draft.updated
    if (!privateMode && writeDraft(space, draft)) temporary.get(space)?.delete(draft.id)
    else {
      // A failed write leaves the old value on disk. Split the two copies
      // now so deleting or retrying this one can never replace the other.
      if (current?.id === draft.id && !onlyInMemory(space, draft.id))
        draft = { ...draft, id: crypto.randomUUID() }
      if (!temporary.has(space)) temporary.set(space, new Map())
      temporary.get(space)!.set(draft.id, draft)
    }
    current = draft
    refresh(space, draft)
    return draft.id
  }
  function pause() {
    separate()
    privateMode = true
  }
  return { record, separate, pause }
}
