import { grids, readMapLook, tones } from '../office/mapAppearanceStore'

export type BuilderLook = {
  grid: keyof typeof grids
  tone: keyof typeof tones
  agents: boolean
  avatars: boolean
  tinted: boolean
  curved: boolean
}
const key = 'relay:builder:look:v1'
const flags = ['agents', 'avatars', 'tinted', 'curved'] as const

export function validBuilderLook(value: unknown): value is BuilderLook {
  const look = value as BuilderLook
  return (
    !!look &&
    typeof look.grid === 'string' &&
    Object.hasOwn(grids, look.grid) &&
    typeof look.tone === 'string' &&
    Object.hasOwn(tones, look.tone) &&
    flags.every((k) => typeof look[k] === 'boolean') &&
    Object.keys(look).length === flags.length + 2
  )
}

export function fromMap(): BuilderLook {
  const map = readMapLook()
  return {
    grid: map.grid,
    tone: map.tone,
    agents: map.heading === 'agent',
    avatars: map.avatars,
    tinted: map.messageColor !== 'theme',
    curved: true,
  }
}

// Null follows the Map. Older saved workspaces omit this property entirely.
export function builderOverride(): BuilderLook | null {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (validBuilderLook(saved)) return saved
  } catch {
    /* The builder can still use the current Map style. */
  }
  return null
}
export function readBuilderLook() {
  return builderOverride() ?? fromMap()
}
export function writeBuilderLook(value: BuilderLook | null) {
  if (value) localStorage.setItem(key, JSON.stringify(value))
  else localStorage.removeItem(key)
}
