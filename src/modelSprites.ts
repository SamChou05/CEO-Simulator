import { characters } from './spriteArt'
import { themes, tracks, type Kind } from './spriteThemes'
import { act, type Action } from './spriteActions'
import { evolve } from './spriteEvolution'
// 32 × 27 pixel portraits. The same geometry is used standalone and at a desk.
// Silhouettes carry the family at small sizes, even without color.
export const paints = {
  mint: ['#134742', '#117969', '#20b794', '#6af0c0', '#d2fff2'],
  cobalt: ['#172f72', '#234da7', '#387cf5', '#71cdff', '#dbfaff'],
  iris: ['#392277', '#5b3ac2', '#8864fa', '#b5a0ff', '#f2e6ff'],
  coral: ['#752c27', '#b44527', '#ed693e', '#ffab70', '#ffead0'],
  peach: ['#713330', '#ad5036', '#ec805c', '#ffc090', '#fff1d8'],
  gold: ['#74421b', '#bc701c', '#ffac21', '#ffda64', '#fff9ca'],
  frost: ['#233a60', '#36629e', '#659cf5', '#90e5ff', '#eefeff'],
  rose: ['#752349', '#ae3665', '#ed5488', '#ff98b9', '#fff1f5'],
  lagoon: ['#123f64', '#166e9a', '#12add3', '#66e5fa', '#e1ffff'],
  orchid: ['#55236e', '#8435af', '#b45cee', '#dd9dff', '#fae8ff'],
  lime: ['#2f5436', '#548230', '#92c649', '#c1f270', '#f1ffce'],
  steel: ['#253047', '#404e67', '#69829e', '#aac7d9', '#eaf6ff'],
  graphite: ['#191e30', '#2d3544', '#525a6c', '#a2abbf', '#f5f8ff'],
} as const

const family = (paint: keyof typeof paints, kind: Kind) => ({ paint, kind })

export function modelFamily(model = '') {
  const id = model
    .trim()
    .toLowerCase()
    .split('/')
    .pop()!
    .replace(/^(?:openai|anthropic|google|xai|ollama):/, '')
    .replace(/^(?:us\.|eu\.|apac\.)?(?:anthropic|amazon|meta|google)\./, '')

  // A named model line survives a version bump, account change or alias.
  const line = id.match(/^(?:gpt(?:[- ]\d+(?:\.\d+)*)?[- ]+)?(astra|sol|terra|luna|reserve)\b/)?.[1]
  if (line === 'astra') return family('iris', 'astra')
  if (line === 'sol') return family('coral', 'sol')
  if (line === 'terra') return family('cobalt', 'terra')
  if (line === 'luna') return family('frost', 'luna')
  if (line === 'reserve') return family('orchid', 'reserve')
  if (/^(?:gpt-[\d.]+-)?codex-.*(?:spark|mini)/.test(id)) return family('lagoon', 'spark')
  if (/^(?:gpt-[\d.]+-)?codex\b/.test(id)) return family(/max/.test(id) ? 'iris' : 'cobalt', 'hood')
  if (/^gpt[-.]?oss/.test(id)) return family('steel', 'keys')
  if (/^(chat)?gpt-4/.test(id)) return family('lagoon', 'shell')
  if (/^(chat)?gpt-.*(mini|nano)/.test(id)) return family('lime', 'sprout')
  if (/^(chat)?gpt\b/.test(id))
    return family(
      /pro/.test(id) ? 'gold' : /^gpt-6/.test(id) ? 'iris' : 'mint',
      /^gpt-6/.test(id) ? 'crystal' : 'orbit',
    )
  if (/^o\d/.test(id)) return family('gold', 'owl')
  if (/^(claude|opus|sonnet|haiku)\b/.test(id)) {
    if (/haiku/.test(id)) return family('mint', 'leaf')
    if (/opus/.test(id)) return family('coral', 'crown')
    return family('peach', 'sun')
  }
  if (/^gemini\b/.test(id)) return /flash/.test(id) ? family('lagoon', 'flash') : family('frost', 'twins')
  if (/^gemma/.test(id)) return family('mint', 'star')
  if (/^grok/.test(id)) return family('graphite', 'bandit')
  if (/^deepseek/.test(id))
    return /r1|reasoner/.test(id) ? family('cobalt', 'dolphin') : family('lagoon', 'whale')
  if (/^(meta-)?llama/.test(id)) return family('iris', 'llama')
  if (/^(devstral|codestral)/.test(id)) return family('coral', 'forge')
  if (/^(mistral|ministral|mixtral|magistral|pixtral)/.test(id)) return family('coral', 'mesa')
  if (/^qwen|^qwq/.test(id)) return family('orchid', 'fox')
  if (/^kimi|^moonshot/.test(id)) return family('iris', 'moon')
  if (/^glm|^chatglm/.test(id)) return family('mint', 'tower')
  if (/^command|^cohere/.test(id)) return family('rose', 'radio')
  if (/^nova/.test(id)) return family('coral', 'nova')
  if (/^minimax/.test(id)) return family('rose', 'rabbit')
  if (/^sonar/.test(id)) return family('lagoon', 'diver')
  if (/^nemotron/.test(id)) return family('lime', 'mantis')
  if (/^ernie/.test(id)) return family('cobalt', 'pup')
  if (/^phi-?\d/.test(id)) return family('lime', 'frog')
  // Unlisted providers get a stable robot, never another family's mascot.
  // Only the model ID contributes, including when legacy skins differ.
  const colors = Object.keys(paints) as (keyof typeof paints)[]
  const seed = [...id].reduce((value, ch) => (Math.imul(value, 31) + ch.charCodeAt(0)) >>> 0, 0)
  return { ...family(id ? colors[seed % colors.length] : 'steel', 'bot'), antenna: id ? seed % 4 : undefined }
}
const art = Object.fromEntries(
  Object.entries(characters).map(([kind, lines]) => [kind, lines.trim().split('\n')]),
) as Record<Kind, string[]>

const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']
export type Speed = 'fast' | 'ultrafast' | 'standard' | 'flex'
export function portrait(
  c: CanvasRenderingContext2D,
  model?: string,
  effort?: string,
  speed?: Speed,
  phase = 0,
  action?: Action,
) {
  const identity = modelFamily(model)
  const { paint, kind } = identity
  const [edge, shade, main, hi, glint] = paints[paint]
  const ink = '#191932'
  const palette: Record<string, string> = {
    K: ink,
    E: edge,
    B: shade,
    A: main,
    C: hi,
    D: glint,
    W: '#fffcf1',
    P: '#ff8d92',
    G: '#d67c26',
    Y: '#ffda54',
    I: '#86edff',
    V: '#9963ff',
    L: '#9bf346',
    X: '#1db579',
    J: '#146556',
    R: '#eb4034',
    O: '#ff9129',
    F: '#3862cf',
    H: '#b2cbff',
    T: '#16bce4',
  }
  const level = levels.indexOf(effort?.trim().toLowerCase() ?? '') + 1
  const [colors, seed, wake, motion] = themes[kind]
  for (const [i, k] of [...colors].entries()) palette[i] = palette[k]
  const [rise, run, tilt] = tracks[motion]
  const boosted = speed === 'fast' || speed === 'ultrafast'
  const warp = speed === 'ultrafast'
  const idle = speed === 'flex'
  const centered = motion === 'pulse' || motion === 'erupt' || motion === 'roll'
  const p = action === 'thinking' ? Math.floor(phase / 2) % 8 : phase % 8
  const x = 16 + (boosted && !centered ? 3 : 0) + run[p]
  const y = 13 + rise[p] - (idle ? 2 : 0)
  const lean = boosted ? tilt + (warp ? Math.sign(tilt) : 0) : 0
  const rows = art[kind]
  function dot(x: number, y: number, k: string, r = 0) {
    c.fillStyle = palette[k]
    c.fillRect(Math.round(x) - r, Math.round(y) - r, r * 2 + 1, r * 2 + 1)
  }
  function line(ax: number, ay: number, bx: number, by: number, k: string, width = 0) {
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(ax - bx), Math.abs(ay - by))))
    for (let i = 0; i <= n; i++) dot(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, k, width)
  }
  function stamp(image: string | string[], cx: number, cy: number, slant = 0) {
    const pixels = typeof image === 'string' ? image.split('/') : image
    for (const outline of [true, false])
      pixels.forEach((row, j) => {
        const left = Math.round(cx - row.length / 2 + slant * (0.5 - j / pixels.length))
        const top = Math.round(cy - pixels.length / 2) + j
        for (let i = 0; i < row.length; i++) {
          const k = row[i]
          if (k === '.') continue
          if (outline) {
            c.fillStyle = ink
            c.fillRect(left + i - 1, top, 3, 1)
            c.fillRect(left + i, top - 1, 1, 3)
          } else dot(left + i, top, k)
        }
      })
  }
  function ellipse(cx: number, cy: number, rx: number, ry: number, tint: string, slope = 0) {
    for (const outline of [true, false])
      for (let i = 0; i < 96; i++) {
        const a = (i * Math.PI) / 48
        dot(
          cx + rx * Math.cos(a),
          cy + ry * Math.sin(a) + slope * Math.cos(a),
          outline ? 'K' : tint,
          outline ? 1 : 0,
        )
      }
  }
  const body = (image: string | string[] = rows, dy = 0) => {
    const center = Math.min(x, kind === 'sol' || kind === 'astra' || kind === 'crown' ? 19 : 21)
    stamp(image, center, y + dy, lean)
    if ('antenna' in identity && identity.antenna !== undefined) {
      const antenna = ['D/CDC/D', 'C.C/CAC/AAA', 'AAA/AWA/AAA', 'C...C/A.A.A/AAAAA']
      stamp(antenna[identity.antenna], center, y - 6)
    }
  }

  // The wake has its own path and material. It remains readable when
  // animation is disabled and does not shift the effort artwork.
  if (idle) {
    if (kind === 'astra') {
      for (let j = 0; j < 3; j++) stamp(wake, 6 + j * 10, 21 + (j % 2) * 2 + rise[p])
    } else if (kind === 'sol') {
      for (let j = 0; j < 3; j++) line(2 + j * 4, 20 + 2 * j, 29 - j * 4, 20 + 2 * j, ['Y', 'O', 'R'][j])
    } else if (kind === 'terra') {
      for (let j = 0; j < 6; j++) stamp(wake, 5 + j * 4, 21 + ((j + p) % 2))
    } else if (kind === 'luna') {
      stamp('....WWW.../..WWWWWWW./.WWWWWWWWW/HHHHHHHHHH', 10 + run[p], 21)
      stamp('..WWW.../.WWWWWW./HHHHHHHH', 21 + run[p], 22)
    } else if (motion === 'swim' || motion === 'roll' || motion === 'glide') {
      for (let i = 1; i < 30; i++) {
        const yy = 23 + Math.round(Math.sin((i + p) * 0.6))
        dot(i, yy, 'K', 1)
        dot(i - 1, yy, '1')
      }
    } else if (motion === 'leap' || motion === 'skip' || motion === 'beat') {
      stamp(wake, 7 + (p % 3), 23)
      stamp(wake, 24 - (p % 3), 21)
    } else ellipse(16, 22, 10, 2, '1')
    if (kind !== 'sol') stamp(seed, 16 + run[p], 23)
  }
  if (boosted) {
    const n = warp ? 6 : 3
    for (let i = 0; i < n; i++) {
      const t = (p + i * 3) % 8
      const d = (i + 1) / (n + 1)
      const a = (p / 8 + i / n) * Math.PI * 2
      switch (motion) {
        case 'erupt':
          line(16, 14, 16 + Math.cos(a) * 15, 14 + Math.sin(a) * 12, '0', 1)
          stamp(wake, 16 + Math.cos(a) * 13, 13 + Math.sin(a) * 10)
          break
        case 'roll':
          if (i < 2) ellipse(16, 13, 14, warp ? 6 : 3, '1', i % 2 ? 5 : -5)
          stamp(wake, 16 + Math.cos(a) * 14, 13 + Math.sin(a) * 10)
          break
        case 'pulse':
          if (i < 2) ellipse(16, 13, 12 + i * 2, 11 - i * 4, '1', i ? 3 : -3)
          stamp(wake, 16 + Math.sin(a) * 14, 13 + Math.cos(a) * 11)
          break
        case 'arc':
        case 'shoot':
          if (kind === 'astra') {
            // Shooting stars cross the sky at a shallow diagonal.
            const y0 = 5 + 20 * d
            line(2 + t, y0, 17, y0 - 6, '0')
            stamp(wake, 2 + t, y0)
            break
          }
          line(16, 13, 1 + (t % 4), 2 + d * 22, '0', 1)
          line(17, 13, 2 + (t % 4), 2 + d * 22, i % 2 ? '2' : '1')
          break
        case 'swim':
        case 'glide':
          if (kind === 'luna') {
            stamp(i % 2 ? seed : wake, 3 + (t % 6), 1 + d * 25)
            break
          }
          for (let j = 0; j < 17; j++)
            dot(j, 3 + 19 * d + Math.sin((j + t) * 0.45) * 2, i % 2 ? '2' : '1', warp ? 1 : 0)
          break
        case 'beat':
          line(18, 14, 1 + (i % 3), 4 + d * 17, '1', 1)
          stamp(wake, 4 + t, 4 + d * 17)
          break
        case 'skip':
        case 'leap':
          stamp(wake, 2 + (((t + i) * 2) % 16), 23 - Math.sin(d * Math.PI) * 6)
          break
        case 'fold':
        case 'drill':
          line(1 + (t % 3), 2 + 22 * d, 14, 2 + 22 * d, warp ? '1' : '0', 1)
          line(1 + (t % 3), 2 + 22 * d, 14, 2 + 22 * d, '2')
          break
      }
    }
    if (!centered) stamp(wake, 3 + (p % 3), 12 + rise[p])
  }
  const draw = { x, y, p, stamp, line, dot, ellipse, body, seed }
  evolve(kind, level, draw)
  // Foreground particles keep the speed legible on a fully evolved form.
  if (boosted) {
    stamp(wake, 3 + run[p], 21 + rise[p])
    if (warp) {
      stamp(wake, 27 - run[p], 4 + rise[p])
      stamp(seed, 10 + run[p], 23 + rise[p])
      if (kind === 'astra') stamp('...I/..IW/.IWV/IWV', 3, 3 + (p % 3))
      if (kind === 'sol') stamp('R...R/OY.YO/.YWY./..W..', 16, 3)
      if (kind === 'terra') stamp(wake, 26, 21 - run[p])
      if (kind === 'luna') stamp(seed, 5 + run[p], 4)
    }
  }
  if (action) act(kind, action, phase, draw)
}
