import { createContext, useContext, useMemo, type CSSProperties, type ReactNode } from 'react'
import { useLocalText } from '../localDrafts'
import { colors, type Hue } from '../preferences'
import { uniqueById } from '../records'
import type { Project } from '../types'

export type MapAccent = { color: Hue; label?: string }
type Saved = MapAccent & { id: string }
type Accents = {
  get: (id: string) => MapAccent | undefined
  sender: (id: string) => keyof typeof senderColors | undefined
  editable: (id: string) => boolean
  change: (id: string, accent?: MapAccent) => void
  temporary: boolean
}
const Context = createContext<Accents>({
  get: () => undefined,
  sender: () => undefined,
  editable: () => false,
  change: () => {},
  temporary: false,
})

export function useMapAccents() {
  return useContext(Context)
}

export const labelLimit = 20
// The six sprite families in Avatar supply defaults. A map label always
// overrides its sprite, so repeated avatars can be distinguished locally.
const families = ['Violet', 'Blue', 'Orange', 'Teal', 'Rose', 'Gold'] as const
export const senderColors = {
  ...(Object.fromEntries(
    Object.entries(colors).map(([key, tones]) => [key, 'light-dark(' + tones.join(',') + ')']),
  ) as Record<Hue, string>),
  Gold: 'light-dark(#996211, #efbf49)',
}
function senderHue(skin: number, label?: MapAccent): keyof typeof senderColors {
  return label?.color ?? families[skin % 6] ?? 'Graphite'
}
export function accentStyle(color: keyof typeof senderColors) {
  return { '--agent-accent': senderColors[color] } as CSSProperties
}

function parse(text: string) {
  const result = new Map<string, MapAccent>()
  try {
    const saved = JSON.parse(text || '[]')
    for (const { id, color, label } of uniqueById<Saved>(saved)) {
      if (typeof color !== 'string' || !Object.hasOwn(colors, color)) continue
      if (label !== undefined && (typeof label !== 'string' || !label.trim() || label.length > labelLimit))
        continue
      result.set(id, { color, label })
    }
  } catch {
    // An unreadable local setting must not prevent opening the Map.
  }
  return result
}

export function MapAccentProvider({
  p,
  disabled,
  children,
}: {
  p: Project
  disabled?: boolean
  children: ReactNode
}) {
  // A label follows the agent through renames and mission filters. Only
  // stable IDs and appearance are saved, never the roster or assignments.
  const key = 'relay:map-accents:v1:' + JSON.stringify([p.id, !!p.demo])
  const { text, setText, temporary } = useLocalText(key)
  const saved = useMemo(() => parse(text), [text])
  const agents = useMemo(() => new Map(uniqueById(p.workers).map((w) => [w.id, w])), [p.workers])
  const editable = (id: string) => !disabled && typeof p.id === 'string' && !!p.id.trim() && agents.has(id)
  const get = (id: string) => (editable(id) ? saved.get(id) : undefined)
  function sender(id: string) {
    const worker = agents.get(id)
    if (worker && !worker.archived) return senderHue(worker.skin, get(id))
  }
  function change(id: string, accent?: MapAccent) {
    if (!editable(id)) return
    const next = new Map(saved)
    if (accent) next.set(id, accent)
    else next.delete(id)
    setText(
      next.size ? JSON.stringify([...next].map(([id, { color, label }]) => ({ id, color, label }))) : '',
    )
  }
  return <Context.Provider value={{ get, sender, editable, change, temporary }}>{children}</Context.Provider>
}
