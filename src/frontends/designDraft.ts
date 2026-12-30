import { useState } from 'react'

export type DraftCode = { source: string; definitions: string; pending: boolean }
export type DesignDraft = {
  base: string
  preview?: { app: unknown; conversation?: unknown }
  code?: DraftCode
}

type DraftState = {
  key?: string
  draft?: DesignDraft
  paused?: boolean
  invalid?: boolean
  temporary?: boolean
}

function read(key?: string): DraftState {
  if (!key) return {}
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) return { key }
    const draft = JSON.parse(raw)
    if (
      typeof draft?.base !== 'string' ||
      (!draft.preview && !draft.code) ||
      (draft.preview && (typeof draft.preview !== 'object' || !Object.hasOwn(draft.preview, 'app'))) ||
      (draft.code &&
        (typeof draft.code.source !== 'string' ||
          typeof draft.code.definitions !== 'string' ||
          typeof draft.code.pending !== 'boolean'))
    )
      return { key, invalid: true }
    return { key, draft, paused: true }
  } catch (error) {
    return { key, invalid: error instanceof SyntaxError, temporary: !(error instanceof SyntaxError) }
  }
}

export function editablePreview(value: unknown): DraftCode | undefined {
  if (value && typeof value === 'object' && 'source' in value && typeof value.source === 'string') {
    const apis = 'apis' in value ? value.apis : []
    return { source: value.source, definitions: JSON.stringify(apis, null, 2) ?? '[]', pending: true }
  }
}

export function useDesignDraft(space?: string) {
  const key = space && space !== 'coding' ? 'relay:frontend-design-draft:v1:' + space : undefined
  const [state, set] = useState(() => read(key))
  const current = state.key === key ? state : read(key)
  if (state.key !== key) set(current)

  function write(draft?: DesignDraft, paused = false) {
    if (!key) return
    let temporary = false
    try {
      if (draft) sessionStorage.setItem(key, JSON.stringify(draft))
      else sessionStorage.removeItem(key)
    } catch {
      temporary = true
    }
    set({ key, draft, paused, temporary })
  }

  return { ...current, write }
}
