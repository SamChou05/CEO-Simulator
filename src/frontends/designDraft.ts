import { useMemo } from 'react'
import { designerBook, useDesignerSlot } from './designerBook'

export type DraftCode = { source: string; definitions: string; pending: boolean }
export type DesignDraft = {
  base: string
  preview?: { app: unknown; conversation?: unknown }
  code?: DraftCode
  // Keep the previous preview for comparison without starting it on resume.
  reviewCode?: true
}

export function readDesignDraft(raw: string): DesignDraft | undefined {
  try {
    if (!raw) return
    const draft = JSON.parse(raw)
    if (
      typeof draft?.base !== 'string' ||
      (!draft.preview && !draft.code) ||
      (draft.reviewCode !== undefined && (draft.reviewCode !== true || draft.code?.pending !== true)) ||
      (draft.preview && (typeof draft.preview !== 'object' || !Object.hasOwn(draft.preview, 'app'))) ||
      (draft.code &&
        (typeof draft.code.source !== 'string' ||
          typeof draft.code.definitions !== 'string' ||
          typeof draft.code.pending !== 'boolean'))
    )
      return
    return draft
  } catch {}
}

export function editablePreview(value: unknown): DraftCode | undefined {
  if (value && typeof value === 'object' && 'source' in value && typeof value.source === 'string') {
    const apis = 'apis' in value ? value.apis : []
    return { source: value.source, definitions: JSON.stringify(apis, null, 2) ?? '[]', pending: true }
  }
}

export function useDesignDraft(scope: string) {
  const slot = useDesignerSlot(scope, 'design')
  const draft = useMemo(() => readDesignDraft(slot.text), [slot.text])
  const key = scope !== 'coding' ? slot.key : undefined
  function write(next?: DesignDraft, paused = false) {
    if (key) return designerBook(scope).write('design', next ? JSON.stringify(next) : '', paused)
  }
  return { key, draft, invalid: !!slot.text && !draft, paused: slot.paused, write }
}
