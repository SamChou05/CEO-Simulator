export const validAccent = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

// Relative luminance in linear sRGB, with separate contrast budgets for
// colored text on tinted surfaces and white text on a solid button.
function luminance(rgb: number[]) {
  const [r, g, b] = rgb.map((n) => {
    const v = n / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

// Use the smallest mix of white or black that reaches the readable range.
function tone(rgb: number[], min: number, max: number) {
  const brighten = luminance(rgb) < min
  const mix = (amount: number) => rgb.map((n) => Math.round(n + ((brighten ? 255 : 0) - n) * (amount / 255)))
  let low = 0
  let high = 255
  while (low < high) {
    const mid = (low + high) >>> 1
    const lightness = luminance(mix(mid))
    if (brighten ? lightness < min : lightness > max) low = mid + 1
    else high = mid
  }
  return (
    '#' +
    mix(low)
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
  )
}

export function customTones(hex: string, dark: boolean) {
  const rgb = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return {
    // 4.5:1 on the 10% tint in workspace.css and the dark selected surface.
    accent: dark ? tone(rgb, 0.45, 1) : tone(rgb, 0, 0.135),
    // Also keep near-black buttons distinguishable from the dark surface.
    primary: tone(rgb, dark ? 0.15 : 0, 0.18),
  }
}
