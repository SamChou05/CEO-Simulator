import type { Kind } from './spriteThemes'

export type Canvas = {
  x: number
  y: number
  p: number
  stamp: (image: string | string[], cx: number, cy: number, slant?: number) => void
  line: (ax: number, ay: number, bx: number, by: number, k: string, width?: number) => void
  dot: (x: number, y: number, k: string, r?: number) => void
  ellipse: (cx: number, cy: number, rx: number, ry: number, tint: string, slope?: number) => void
  body: (image?: string | string[], dy?: number) => void
  seed: string
}

// As Astra becomes a constellation, its original five points become
// junctions. Leave the eyes in the center and light the links in order.
function astra(level: number, { x, y, p, body, stamp, line, seed }: Canvas) {
  const glint = 'I/IWI/I'
  const star = 'W/DWD/CCDWDCC/CCWWWWWCC/ACWWWWACA/ACKWKCA/BCWPWCB/BBB.BBB/BB...BB'
  if (level === 1) {
    stamp(star, x, y)
    return
  }
  if (level === 2) {
    body()
    stamp(glint, 4, 6)
    return
  }
  if (level === 3) {
    body()
    stamp(seed, 5, 5)
    stamp(seed, 26, 22)
    stamp(glint, 27, 5)
    return
  }
  const points = [
    [3, 12],
    [7, 4],
    [15, 2],
    [23, 5],
    [28, 3],
    [29, 14],
    [26, 22],
    [17, 24],
    [9, 20],
    [2, 24],
  ]
  const shape =
    level === 4
      ? [0, 1, 2, 3, 4]
      : level === 5
        ? [0, 1, 2, 3, 5, 6, 7, 8, 0]
        : level === 6
          ? [0, 1, 3, 4, 5, 6, 7, 8, 9, 0]
          : level === 7
            ? [2, 6, 0, 5, 8, 2]
            : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 0, 2, 5, 7, 0]
  for (const outline of [true, false])
    for (let i = 1; i < shape.length; i++) {
      const [ax, ay] = points[shape[i - 1]],
        [bx, by] = points[shape[i]]
      line(ax, ay, bx, by, outline ? 'K' : (i + p) % 4 ? 'V' : 'I', outline ? 1 : 0)
    }
  if (level < 6) body(undefined, level === 4 ? 2 : 0)
  else stamp(star, 16, 13)
  for (const i of new Set(shape)) {
    const [a, b] = points[i]
    stamp((i + p) % 4 === 0 ? seed : glint, a, b)
  }
  if (level === 6 || level === 8) {
    for (const i of [1, 4, 6, 9]) {
      const [a, b] = points[i]
      line(a, b, 16, 13, level === 8 ? 'I' : 'V')
    }
    stamp(star, 16, 13)
  }
}

function sol(level: number, { x, y, p, body, stamp, line, ellipse, seed }: Canvas) {
  const core =
    'YYYYYYY/YWWWWWWWY/YWWWWWWWWWY/YWWKKWWWKKWWY/YWWKKWWWKKWWY/YPPWWWWWWWPPY/YWWKKKKKWWY/AYWWWWWWYA/OOYYYYYOO/AAAAA'
  if (level === 1) {
    stamp(core, x, y)
    return
  }
  if (level === 2) {
    body()
    stamp('Y/YWY/Y', 6, 5)
    return
  }
  if (level === 3) {
    for (const dir of [-1, 1]) ellipse(16 + dir * 8, 12, 6, 8, 'O', dir * 4)
    body()
    return
  }
  // A quiet corona gives way to long prominences and then a white-hot shock front.
  if (level >= 6) ellipse(16, 13, 14, 11, level === 8 ? 'I' : 'Y')
  const rays = [0, 0, 0, 0, 8, 12, 16, 20, 24][level]
  for (let i = 0; i < rays; i++) {
    const angle = ((i + p / 8) * Math.PI * 2) / rays
    const r = i % 2 === 0 ? 1 : level >= 7 ? 0.78 : 0.68
    const a = 16 + Math.cos(angle) * r * 14,
      b = 13 + Math.sin(angle) * r * 12
    line(16, 13, a, b, level === 8 ? 'V' : 'R', 1)
    line(16, 13, a, b, level >= 7 ? 'W' : 'Y')
    if (level === 5 && i % 3 === 0) stamp(seed, a, b)
  }
  if (level <= 5) body()
  else {
    if (level === 6) ellipse(16, 13, 10, 8, 'O')
    if (level >= 7) {
      for (const slope of [-4, 4]) {
        line(0, 13 + slope, 31, 13 - slope, level === 8 ? 'I' : 'Y', 1)
        line(0, 13 + slope, 31, 13 - slope, 'W')
      }
      for (const side of [3, 28]) stamp('W/YWY/W', side, 5 + (p % 2))
    }
    stamp(core, 16, 13)
  }
}

function terra(level: number, { x, y, p, stamp, line, ellipse, body, seed }: Canvas) {
  if (level === 1) {
    stamp('WWW/LLWWCCA/LLLXAACA/CAKKAAKKA/CAKKAALKA/ALLAAALXA/AXXWAAA/BBWWB', x, y)
    return
  }
  if (level === 2) {
    body()
    stamp(seed, 19, 3)
    return
  }
  if (level === 3) {
    body(undefined, 1)
    stamp('...L.../XL.XLLL/LXLLXX./.XXJ.../...J...', 16, 3)
    return
  }
  const tree = '..L../.LLL./XLLXL/XXXLX/.XXX./..G../..G..'
  if (level >= 5) {
    for (const xx of [5, 27]) {
      line(xx, 5, xx, 20, 'J', 1)
      for (const yy of [5, 12, 18]) stamp(seed, xx + ((p + yy) % 2), yy)
    }
  }
  if (level >= 6) {
    for (const xx of [9, 15, 22]) stamp(tree, xx, 5 + (p % 2))
    ellipse(16, 16, 13, 8, 'I')
  }
  if (level >= 7) {
    ellipse(16, 13, 15, 11, 'X')
    for (const a of [3, 28]) stamp('P/PYP/P', a, 13)
  }
  body(undefined, level >= 6 ? 2 : 0)
  if (level === 4) for (const xx of [5, 27]) stamp(tree, xx, 16)
  for (const a of [8, 23]) stamp('..WW./.WWWW./IIIIIII', a, 23)
  if (level === 8) {
    stamp('....Y..../.X.XYX.X./LXLLYLLXL/.XXLLLXX./...GGG...', 16, 3)
    for (const xx of [4, 28]) stamp('Y/YYY/Y', xx, 6)
  }
}

function luna(level: number, { p, x, y, body, stamp, ellipse, seed, dot }: Canvas) {
  if (level === 1) {
    stamp('WWWW/WWC../WWA../WDC../WWC../WWCCA/.WWWW', x, y)
    return
  }
  if (level === 2) {
    body()
    stamp(seed, 4, 18)
    return
  }
  if (level >= 4) {
    ellipse(16, 13, 10, 10, level === 7 ? 'Y' : 'H')
    // Waxing moon, full moon, then eclipse.
    for (let j = -8; j <= 8; j++) {
      const r = Math.round(Math.sqrt(81 - j * j))
      const lit = level === 4 ? 6 : level === 5 ? 11 : level === 6 ? 18 : 0
      for (let i = -r; i <= r; i++) stampPixel(i, j, lit)
    }
    function stampPixel(i: number, j: number, lit: number) {
      if (i < lit - 9) dot(16 + i, 13 + j, (i + j) % 7 ? 'H' : 'D')
      else dot(16 + i, 13 + j, 'F')
    }
  }
  if (level === 7 || level === 8) ellipse(16, 13, 13, 12, level === 8 ? 'V' : 'Y')
  if (level === 6) stamp('WW..WW/KK..KK/KK..KK/PP..PP/..KK..', 16, 14)
  else body()
  for (const a of [3, 28]) stamp(level === 3 ? seed : 'Y/YWY/Y', a, 6 + (p % 2))
  if (level >= 5) for (const a of [4, 27]) stamp(seed, a, 21)
  if (level === 8)
    for (let i = 0; i < 5; i++) stamp(i === 2 ? 'W/WWW/W' : seed, 4 + i * 6, 3 + Math.abs(i - 2))
}

// Side profiles and props for the rest of the cast. A character's material
// colors are 0, 1 and 2. The same shapes can read as ice, enamel or fire.
export const parts = {
  tusk: '....2/...21/..211/.2110/21100/11000/10000/11000/.1110',
  brush: '....W/...22/..221/.2210/2211./110../G..../G....',
  cloud: '..W../..WWW.../.WWWWWWW./WWWWWWWWW/IIIIIIII',
  wing: '2..../22.../212../2211./02111/01110/22110/.2111/..211/...01',
  plume: '..2../.222./.212./21212/21012/.101./..0../..0..',
  bolt: '..222/.221./221../12222/..21./.21../.1...',
  claw: '0...0/10.01/12.21/11111/.010./..0../..0..',
  scroll: 'YYY/1WWW1/1W0W1/1WWW1/1W0W1/1WWW1/YYY',
  ear: '..2../.212./.212./.212./.101./.101./..0..',
  shard: '..2../.212./.212./21112/21011/10010/.001./..0..',
  code: '...11/..12./.12../12.../.12../..12./...11',
  fire: '..1../.12../.12.1/11221/12221/01210/.000.',
  tower: '..2../.101./11011/01010/01110/01010/01110/00000',
  fin: '2..../21.../211../2111./21110/11000/.1100',
  ball: '111/12221/12111/01110/000',
  bud: '...22/.2221/2111./0110./..0../..0..',
  speaker: '00000/02120/00000/01110/01210/01110/00000',
  cutlass: '....2/...21/..21./.21../221../..0..',
  signal: '..1../.1.1./1.2.1/.1.1./..1..',
  lens: '111/12221/12021/12221/111',
  petals: '.2.2./21112/.121./21112/.2.2.',
  bone: '1.1/222/.2./.2./222/1.1',
  shell: '..22./.2211/21101/21021/.111.',
  note: '.1111/.1..1/.1..1/.1.22/22...',
  rail: '22222/10001/12021/10001/11111',
  wind: '..11./.1..1/...21/1111./..1../.1...',
} as const
type Part = keyof typeof parts
type Scene =
  | 'ice'
  | 'wavelength'
  | 'dune'
  | 'flight'
  | 'tide'
  | 'orchard'
  | 'keys'
  | 'gears'
  | 'flock'
  | 'temple'
  | 'prism'
  | 'ember'
  | 'symphony'
  | 'meadow'
  | 'rift'
  | 'circuit'
  | 'storm'
  | 'nest'
  | 'spiral'
  | 'crown'
  | 'bunny'
  | 'ink'
// Each entry tells a six-beat story after the hatchling and first spark.
// No family falls back to a generic effort badge or rank.
type Arc = [Part, Scene, Part, Scene, Scene, Scene]
const stories = {
  reserve: ['ball', 'spiral', 'shard', 'rift', 'prism', 'storm'],
  hood: ['code', 'keys', 'rail', 'circuit', 'rift', 'keys'],
  spark: ['bolt', 'circuit', 'code', 'storm', 'keys', 'rift'],
  orbit: ['fin', 'tide', 'tusk', 'ink', 'spiral', 'tide'],
  crystal: ['shard', 'prism', 'lens', 'ice', 'rift', 'prism'],
  sprout: ['bud', 'meadow', 'petals', 'orchard', 'flock', 'meadow'],
  shell: ['shell', 'spiral', 'fin', 'tide', 'ice', 'spiral'],
  keys: ['rail', 'circuit', 'speaker', 'keys', 'wavelength', 'circuit'],
  owl: ['lens', 'gears', 'wing', 'flight', 'temple', 'gears'],
  crown: ['claw', 'crown', 'cutlass', 'tide', 'temple', 'crown'],
  sun: ['petals', 'meadow', 'scroll', 'ink', 'orchard', 'symphony'],
  leaf: ['brush', 'ink', 'wing', 'flock', 'meadow', 'flight'],
  twins: ['lens', 'rift', 'shard', 'prism', 'spiral', 'rift'],
  flash: ['bolt', 'flight', 'wing', 'storm', 'ember', 'flight'],
  star: ['petals', 'prism', 'plume', 'flock', 'ice', 'meadow'],
  bandit: ['cutlass', 'ink', 'tusk', 'rift', 'dune', 'storm'],
  whale: ['cloud', 'tide', 'fin', 'ice', 'storm', 'tide'],
  dolphin: ['fin', 'wavelength', 'ball', 'tide', 'flight', 'wavelength'],
  llama: ['ear', 'nest', 'cloud', 'dune', 'meadow', 'flock'],
  mesa: ['wind', 'dune', 'tower', 'temple', 'storm', 'dune'],
  forge: ['fire', 'ember', 'cutlass', 'gears', 'circuit', 'ember'],
  fox: ['plume', 'ember', 'brush', 'nest', 'flock', 'prism'],
  moon: ['cloud', 'nest', 'lens', 'spiral', 'flock', 'rift'],
  tower: ['tower', 'temple', 'scroll', 'orchard', 'ink', 'temple'],
  radio: ['note', 'wavelength', 'speaker', 'symphony', 'circuit', 'wavelength'],
  rabbit: ['ear', 'bunny', 'ball', 'meadow', 'nest', 'bunny'],
  frog: ['bud', 'orchard', 'petals', 'meadow', 'tide', 'orchard'],
  nova: ['fire', 'flight', 'plume', 'ember', 'storm', 'ember'],
  diver: ['lens', 'wavelength', 'signal', 'ice', 'tide', 'wavelength'],
  mantis: ['cutlass', 'orchard', 'tusk', 'prism', 'circuit', 'orchard'],
  pup: ['bone', 'meadow', 'ear', 'nest', 'dune', 'flock'],
  bot: ['rail', 'gears', 'signal', 'circuit', 'storm', 'gears'],
} satisfies Record<Exclude<Kind, 'astra' | 'sol' | 'terra' | 'luna'>, Arc>

export function evolve(kind: Kind, level: number, d: Canvas) {
  if (level === 0) return d.body()
  if (kind === 'astra') return astra(level, d)
  if (kind === 'sol') return sol(level, d)
  if (kind === 'terra') return terra(level, d)
  if (kind === 'luna') return luna(level, d)
  const { x, y, p, stamp, line, dot, ellipse, body, seed } = d
  const [tool, first, power, second, third, finale] = stories[kind]
  const mirror = (image: string) =>
    image
      .split('/')
      .map((row) => [...row].reverse().join(''))
      .join('/')
  const wave = Math.round(Math.sin((p * Math.PI) / 4) * 2)
  const pair = (prop: Part, cy: number, gap = 12) => {
    stamp(parts[prop], 16 - gap, cy)
    stamp(mirror(parts[prop]), 16 + gap, cy)
  }
  if (level === 1) {
    body()
    // Start with the family's own token tucked under the chin.
    stamp(seed, x, y + 9)
    return
  }
  if (level === 2) {
    body()
    stamp(seed, 4, 6 + wave)
    return
  }
  if (level === 3) {
    body()
    stamp(parts[tool], 26, 15 + wave)
    stamp(seed, 5, 6)
    return
  }
  if (level === 5) {
    pair(power, 12 + wave)
    body()
    stamp(parts[tool], x, 21)
    return
  }
  const scene = level === 4 ? first : level === 6 ? second : level === 7 ? third : finale
  const count = level === 4 ? 3 : level === 6 ? 4 : level === 7 ? 5 : 6
  const polar = (n: number, r = 12) => [16 + Math.cos(n) * r, 13 + Math.sin(n) * r * 0.82] as const
  const orbit = (i: number, n: number) => polar((i / n + p / 24) * 2 * Math.PI)
  const rim = (a: number, b: number, k: string) => {
    line(...polar(a), ...polar(b), k)
  }
  switch (scene) {
    case 'ice':
      for (let i = 0; i < count * 2; i++) stamp(parts.shard, 3 + (26 * i) / (count * 2 - 1), 8 + (i % 3) * 6)
      break
    case 'wavelength':
      for (let i = 1; i < count; i++) ellipse(16, 13, i * 3, 11 - (i % 2) * 2, '1')
      pair('signal', 8 + wave)
      break
    case 'dune':
      for (let i = 1; i < 31; i++) {
        const crest = Math.round(19 - Math.sin((i + p) / 4) * 3)
        line(i, crest, i, 23, '0')
        dot(i, crest, '2')
        dot(i, crest + 1, '1')
      }
      pair('wind', 6 + wave)
      break
    case 'flight':
      pair('wing', 8 + wave, 13)
      pair('cloud', 20 - wave, 10)
      break
    case 'tide':
      for (let i = 0; i < 30; i++) {
        const crest = 18 + Math.round(Math.sin((p + i) * 0.48) * 3)
        line(i, crest, i, 23, '0')
        dot(i, crest, '2', 1)
      }
      pair('fin', 14)
      break
    case 'orchard':
      for (const xx of [5, 27]) {
        line(xx, 5, xx, 21, 'J', 1)
        for (let j = 0; j < count; j++) stamp(parts.bud, xx + 2 * (j % 2), 5 + j * 3)
      }
      pair('petals', 6 + wave)
      break
    case 'keys':
      for (const xx of [4, 28])
        for (let j = 0; j < 3; j++) stamp(j % 2 ? '1/1/1' : '11/1.1/11', xx, 5 + 7 * j + wave)
      line(8, 2, 24, 2, '1')
      break
    case 'gears':
      for (const a of [6, 26]) {
        ellipse(a, 12, 4, 5, '2')
        for (let i = 0; i < 6; i++) {
          const t = ((i + p / 6) * Math.PI) / 3
          dot(a + Math.cos(t) * 5, 12 + Math.sin(t) * 6, '0', 1)
        }
      }
      break
    case 'flock':
      for (let j = 0; j < count; j++) stamp(seed, ...orbit(j, count))
      break
    case 'temple':
      pair('tower', 16)
      for (let i = 0; i < 3; i++) {
        const roof = i * 3 + 2
        line(16, roof - 1, 11 - i * 4, roof + 2, '0', 1)
        line(16, roof - 1, 21 + i * 4, roof + 2, '0', 1)
        line(11 - i * 4, roof + 2, 21 + i * 4, roof + 2, '1')
      }
      stamp(seed, 16, 3)
      line(5, 21, 26, 21, '1', 1)
      break
    case 'prism':
      for (let i = 0; i < 6; i++) rim((i * Math.PI) / 3, ((i + 1) * Math.PI) / 3, '2')
      pair('shard', 11 + wave)
      pair('shard', 6 - wave, 7)
      break
    case 'ember':
      for (let i = 0; i < 7; i++) stamp(parts.fire, 4 + i * 4, 9 + ((i * 7 + p) % 12))
      break
    case 'symphony':
      for (let j = 0; j < 3; j++) line(2, 7 + 5 * j, 29, 3 + 5 * j, '1')
      pair('note', 7 + wave)
      pair('note', 18 - wave, 10)
      break
    case 'meadow':
      line(2, 21, 29, 21, 'J', 1)
      for (let j = 0; j < count; j++) stamp(parts.petals, 4 + (j * 24) / (count - 1), 17 + (j % 2) * 4)
      pair('bud', 13 + wave)
      break
    case 'rift':
      ellipse(16, 13, 14, 7, '1', 6)
      ellipse(16, 13, 14, 7, '2', -6)
      pair('lens', 8 + wave)
      break
    case 'circuit':
      for (const a of [4, 27])
        for (let j = 0; j < count; j++) {
          line(16, 13, a, 4 + j * 4, '1')
          dot(a, 4 + j * 4, '0', 1)
          dot(a, 4 + j * 4, '2')
        }
      break
    case 'storm':
      pair('cloud', 5, 8)
      pair('bolt', 13 + wave)
      break
    case 'nest':
      for (let j = 0; j < 4; j++) ellipse(16, 18 + j, 14 - j, 4, j % 2 ? '1' : '0')
      pair('plume', 12 + wave)
      break
    case 'spiral':
      for (let j = 0; j < 125; j++) {
        const t = j / 7 + p / 4
        const [a, b] = polar(t, j / 9)
        dot(a, b, '0', 1)
        dot(a, b, '2')
      }
      break
    case 'bunny':
      pair('ear', 6, 6)
      pair('ball', 20 + wave)
      break
    case 'ink':
      for (let i = 0; i < 7; i++) line(3, 8 + i * 2, 28, 8 + i * 2, '1')
      pair('brush', 11 + wave)
      break
    case 'crown':
      stamp('2.....2.....2/21...121...12/211.11211.112/1111111111111/0000000000000', 16, 4)
      pair('claw', 13 + wave)
      break
  }
  body()
  if (level === 4) stamp(seed, 26, 5 + wave)
  if (level === 6) stamp(parts[tool], x, 22)
  if (level === 7) {
    stamp(seed, 5, 20 - wave)
    stamp(parts[power], 26, 19 + wave)
  }
  if (level === 8) {
    pair(tool, 20 + wave)
    stamp(parts[power], 16, 4)
    stamp(seed, 27, 6)
  }
}
