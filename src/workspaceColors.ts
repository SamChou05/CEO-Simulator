import { customTones } from './customAccent'

// Project folders and map labels use these same six hues independently.
export const colors = {
  Violet: ['#6755e7', '#ae9cff'],
  Blue: ['#3064d7', '#87b1ff'],
  Teal: ['#087f75', '#69d9c5'],
  Rose: ['#bf3874', '#f99ec7'],
  Orange: ['#c05214', '#ffac78'],
  Graphite: ['#424558', '#c2c5db'],
}
export type Hue = keyof typeof colors

export const palettes = {
  Classic: 'Violet',
  Fjord: 'Blue',
  Grove: 'Teal',
  Clay: 'Orange',
} as const satisfies Record<string, Hue>
export type Palette = keyof typeof palettes
export const validPalette = (value: unknown): value is Palette =>
  typeof value === 'string' && Object.hasOwn(palettes, value)

export type WorkspaceColors = {
  palette?: Palette
  color: Hue
  customAccent?: string
  accentOverride?: boolean
}

// Older layouts were captured on the original neutral surfaces.
export function layoutColors({
  palette,
  accentOverride,
}: WorkspaceColors): Pick<WorkspaceColors, 'palette' | 'accentOverride'> {
  return {
    palette: validPalette(palette) ? palette : 'Classic',
    accentOverride: accentOverride === true ? true : undefined,
  }
}

// A saved accent that predates palettes is also a user choice. Remember
// it even after visiting a palette that happens to use that same hue.
export function hasAccentOverride({
  palette = 'Classic',
  color,
  customAccent,
  accentOverride,
}: WorkspaceColors) {
  return !!customAccent || !!accentOverride || color !== palettes[palette]
}

export function paletteChoice(current: WorkspaceColors, palette: Palette) {
  return hasAccentOverride(current)
    ? { palette, accentOverride: true }
    : { palette, color: palettes[palette] }
}

export function workspaceTones({ palette = 'Classic', color, customAccent }: WorkspaceColors, dark: boolean) {
  if (customAccent) return customTones(customAccent, dark)
  const [light, night] = colors[color]
  // Preserve the original workspace and its saved accents exactly. Colored
  // surfaces need the same contrast limits as the custom color picker.
  if (palette === 'Classic') return { accent: dark ? night : light, primary: light }
  const { accent, primary } = customTones(light, dark)
  return { accent: dark ? customTones(night, dark).accent : accent, primary }
}
