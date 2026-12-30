import { designLimits, validDesign } from '../../server/design-spec.mjs'
import { apiSourceLimit } from '../../server/component-api-spec.mjs'
import type { Design } from './WorkspaceDesign'

export type LayoutCode = { design: Design; edits: Record<string, string> }
export type LayoutDraft = { base: string; design?: Design; code?: LayoutCode; rebased?: true }

export function readLayoutDraft(text: string, space?: string): LayoutDraft | undefined {
  try {
    const value = JSON.parse(text)
    if (
      !value ||
      typeof value.base !== 'string' ||
      (!value.design && !value.code) ||
      (value.rebased !== undefined && value.rebased !== true) ||
      (value.design !== undefined && !validDesign(value.design, space)) ||
      Object.keys(value).some((key) => !['base', 'design', 'code', 'rebased'].includes(key))
    )
      return
    if (value.code !== undefined) {
      const { design, edits } = value.code ?? {}
      if (!validDesign(design, space) || !edits || Object.getPrototypeOf(edits) !== Object.prototype) return
      if (Object.keys(value.code).length !== 2) return
      const limits = new Map<string, number>()
      for (const component of (design as Design).components ?? []) {
        limits.set(component.id, designLimits.source)
        for (const api of component.apis ?? []) limits.set(component.id + '/' + api.id, apiSourceLimit)
      }
      const entries = Object.entries(edits)
      if (
        !entries.length ||
        entries.some(([key, source]) => {
          const limit = limits.get(key)
          return limit === undefined || typeof source !== 'string' || source.length > limit
        })
      )
        return
    }
    return value
  } catch {}
}
