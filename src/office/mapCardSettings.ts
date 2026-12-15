import { useMemo } from 'react'
import { useLocalText } from '../localDrafts'
import { uniqueById } from '../records'
import type { Project } from '../types'
import { colors, type Hue } from '../workspaceColors'
import { detailLabels, headings, type MapLook } from './mapAppearanceStore'

// Sprite numbers are local to the map. The worker keeps its original skin.
export const cardAvatars = { Antenna: 0, Headset: 1, Bolt: 2, Sprout: 3, Bunny: 4, Cat: 5 }
export const cardStyles = { stripe: 'Stripe', fill: 'Fill', border: 'Border' }
type Detail = keyof typeof detailLabels
export type CardSettings = Partial<Pick<MapLook, Detail | 'heading'>> & {
  avatar?: keyof typeof cardAvatars
  emphasis?: keyof typeof cardStyles
  color?: Hue
}
const fields = Object.keys(detailLabels) as Detail[]

// Picking a color on its own adds a stripe. In a batch, preserve any
// existing emphasis on each agent unless it was explicitly changed.
export function cardEmphasis(card?: CardSettings) {
  return card?.emphasis ?? (card?.color ? 'stripe' : undefined)
}

// Only store explicit differences. A card still inherits future layout or
// appearance changes for every field the user hasn't overridden.
function parse(text: string) {
  const settings = new Map<string, CardSettings>()
  try {
    const entries = uniqueById<{ id: string } & CardSettings>(JSON.parse(text || '[]'))
    for (const entry of entries) {
      const patch: CardSettings = {}
      if (typeof entry.heading === 'string' && Object.hasOwn(headings, entry.heading))
        patch.heading = entry.heading
      if (typeof entry.avatar === 'string' && Object.hasOwn(cardAvatars, entry.avatar))
        patch.avatar = entry.avatar
      if (typeof entry.emphasis === 'string' && Object.hasOwn(cardStyles, entry.emphasis))
        patch.emphasis = entry.emphasis
      if (typeof entry.color === 'string' && Object.hasOwn(colors, entry.color)) patch.color = entry.color
      for (const key of fields) if (typeof entry[key] === 'boolean') patch[key] = entry[key]
      if (Object.keys(patch).length) settings.set(entry.id, patch)
    }
  } catch {
    // Damaged local settings leave the shared appearance in force.
  }
  return settings
}

export function useCardSettings(p: Project, unavailable?: boolean) {
  const key = 'relay:card-fields:v1:' + JSON.stringify([p.id, !!p.demo])
  const { text, updateText, temporary } = useLocalText(key)
  const stored = useMemo(() => parse(text), [text])
  const known = useMemo(
    () =>
      new Set(
        uniqueById(p.workers)
          .filter((w) => !w.archived)
          .map((w) => w.id),
      ),
    [p.workers],
  )
  function editable(id: string) {
    return !unavailable && !!p.id?.trim() && known.has(id)
  }
  const get = (id: string) => (editable(id) ? stored.get(id) : undefined)
  function changeMany(ids: string[], patch?: CardSettings) {
    if (!ids.length || !ids.every(editable)) return
    updateText((latest) => {
      const next = parse(latest)
      for (const id of ids) {
        const settings = patch && { ...next.get(id), ...patch }
        if (settings && Object.values(settings).some((value) => value !== undefined)) next.set(id, settings)
        else next.delete(id)
      }
      return next.size ? JSON.stringify(Array.from(next, ([id, values]) => ({ id, ...values }))) : ''
    })
  }
  return {
    get,
    editable,
    change: (id: string, patch?: CardSettings) => changeMany([id], patch),
    changeMany,
    temporary,
  }
}
