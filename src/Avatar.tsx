import { memo, useLayoutEffect, useRef } from 'react'
const colors = [
  ['#433172', '#694cc1', '#9374fc', '#c6acff', '#ede2ff'],
  ['#284373', '#356cca', '#539bf8', '#88ceff', '#ddf6ff'],
  ['#733645', '#c26038', '#fa913a', '#ffc254', '#fff3be'],
  ['#245152', '#249578', '#42c994', '#8cedb3', '#cdffdb'],
  ['#753667', '#c45083', '#fa83aa', '#ffafc7', '#ffe1e8'],
  ['#593b1f', '#c68b21', '#efbf29', '#ffda59', '#fff8b6'],
]
// A pin on the shell identifies the reported model family. Keep the agent's
// original silhouette and palette when it changes models or loses telemetry.
function pin(model: string) {
  if (/^claude-/i.test(model)) return ['#ffc59c', '..X..', 'X.X.X', '.XXX.', 'X.X.X', '..X..']
  if (/^gemini-/i.test(model)) return ['#9ad6ff', '..X..', '..X..', 'XXXXX', '..X..', '..X..']
  if (/\bcodex\b/i.test(model)) return ['#76eff4', 'XX...', '.XX..', '..XX.', '.XX..', 'XX...']
  if (/^gpt-6\b/i.test(model)) return ['#98cfff', 'X...X', 'XXXXX', 'XXXXX', '.XXX.', '..X..']
  if (/^gpt-5\b/i.test(model)) return ['#d3afff', '..X..', '.XXX.', 'XXXXX', '.XXX.', '..X..']
  if (/^gpt-/i.test(model)) return ['#ffaee0', '.XXX.', 'X...X', 'X.X.X', 'X...X', '.XXX.']
  if (/^o\d/i.test(model)) return ['#fff8ad', '.XXX.', 'XX.XX', 'X...X', 'XX.XX', '.XXX.']
}
// Light additional segments for higher reasoning levels. An unknown level
// leaves the shell bare. The adjacent text gives the exact provider label.
const levels = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
function draw(
  c: CanvasRenderingContext2D,
  skin: number,
  desk: boolean,
  frame: number,
  model?: string,
  effort?: string,
) {
  const [edge, shade, main, hi, glint] = colors[skin % 6]
  const ink = '#27243e',
    white = '#fffdf5'
  const rect = (x: number, y: number, w: number, h: number, color: string) => {
    c.fillStyle = color
    c.fillRect(x, y, w, h)
  }
  function box(x: number, y: number, w: number, h: number, color: string, r = 1) {
    for (let i = 0; i < r; i++) rect(x + r - i, y + i, w - 2 * (r - i), h - i * 2, color)
    rect(x, y + r, w, h - 2 * r, color)
  }
  function sprite(x: number, y: number, rows: string[], pal: Record<string, string>) {
    rows.forEach((s, j) =>
      s.split('').forEach((k, i) => {
        if (pal[k]) rect(x + i, y + j, 1, 1, pal[k])
      }),
    )
  }
  if (desk) {
    box(6, 46, 60, 6, '#71473630', 3)
    box(1, 49, 70, 3, '#724b3530')
    box(2, 48, 68, 3, '#6d453436', 2)
    // Tucked-in chair and caster feet
    box(18, 18, 36, 24, ink, 4)
    box(19, 19, 34, 20, '#474363', 3)
    box(21, 19, 30, 17, '#787697', 2)
    rect(20, 22, 2, 9, '#aba9c3')
    rect(49, 20, 1, 7, '#9492b1')
    rect(27, 40, 18, 7, ink)
    rect(30, 44, 12, 5, ink)
    box(25, 47, 22, 3, ink)
    rect(28, 47, 16, 1, '#726b87')
    rect(26, 49, 4, 2, ink)
    rect(42, 49, 4, 2, ink)
    // two drawer pedestals
    for (const x of [6, 51]) {
      rect(x, 37, 15, 13, '#533341')
      rect(x + 1, 38, 13, 11, '#ac6548')
      rect(x + 2, 41, 10, 7, '#6b4143')
      for (const y of [41, 45]) {
        rect(x + 2, y, 10, 3, '#d58b56')
        rect(x + 2, y, 10, 1, '#efb36e')
        rect(x + 5, y + 1, 4, 1, '#714048')
      }
      rect(x + 1, 48, 13, 1, '#9e5e47')
    }
    for (let i = 0; i < 4; i++) {
      rect(5 - i, 31 + i * 2, 62 + 2 * i, 3, '#553841')
      rect(6 - i, 32 + i * 2, 60 + 2 * i, 2, '#fed297')
    }
    rect(2, 37, 68, 4, '#553841')
    rect(3, 38, 66, 2, '#c6804e')
    rect(3, 37, 66, 1, '#fff0b3')
    rect(7, 33, 58, 1, '#ecac74')
    rect(11, 35, 47, 1, '#f5c18a')
    rect(17, 34, 37, 3, '#ac694b')
    c.save()
    c.translate(20, 0)
    if (frame === 1) c.translate(0, -1)
    box(6, 24, 20, 11, ink, 3)
    box(7, 24, 18, 8, shade, 2)
    rect(8, 26, 15, 3, main)
    for (const x of [2, 23]) {
      box(x, 28 + (frame === 2 ? 1 : 0), 7, 7, ink, 2)
      box(x + 1, 29, 5, 5, main, 1)
      rect(x + 2, 29, 3, 1, glint)
      rect(x + 1, 32, 5, 2, shade)
    }
  }
  const palette = { '#': ink, A: main, B: shade, C: hi, D: glint, W: white }
  if (skin === 4) {
    for (const x of [5, 22])
      sprite(x, 0, ['.####.', '#DCCA#', '#DCCA#', '#CAAB#', '#CAAB#', '#AAAB#', '#AAAB#', '#AAAB#'], palette)
  } else if (skin === 3) {
    sprite(
      8,
      0,
      [
        '.........#######',
        '..####..#DCCCA#',
        '.#DCCA##DCCAA#',
        '..#CAA#CAABB#',
        '...###AB####',
        '......#B#',
        '......#B#',
      ],
      palette,
    )
  } else if (skin === 2) {
    sprite(12, 0, ['....####', '...#DC#', '..#DC#', '.##CD##', '#CCCCA#', '###CA#', '..#A#'], palette)
  } else if (skin === 0) {
    sprite(
      12,
      0,
      ['..####..', '.#DCCA#.', '.#CAAB#.', '.#AABB#.', '..####..', '...##...', '...##...'],
      palette,
    )
  } else if (skin === 1) {
    box(4, 3, 24, 18, ink, 4)
    box(5, 4, 22, 14, shade, 3)
    rect(9, 4, 14, 1, hi)
    rect(7, 6, 18, 4, ink)
  } else {
    for (const x of [4, 21])
      sprite(x, 1, ['..##..', '.#AC#.', '#ABC#.', '#ABCA#', '#ABCA#', '#ABCA#'], palette)
  }
  // Metallic shell
  box(3, 6, 26, 20, ink, 4)
  box(4, 7, 24, 18, edge, 3)
  box(4, 7, 24, 16, shade, 3)
  box(5, 7, 21, 15, main, 3)
  rect(7, 7, 17, 2, hi)
  rect(6, 8, 4, 2, hi)
  rect(8, 7, 6, 1, glint)
  rect(6, 9, 2, 1, glint)
  rect(5, 10, 1, 3, hi)
  rect(25, 9, 1, 2, hi)
  rect(8, 23, 15, 1, main)
  rect(10, 23, 4, 1, hi)
  for (const x of [1, 26]) {
    const h = skin === 1 ? 11 : 8
    box(x, 13, 5, h, ink)
    rect(x + 1, 14, 3, h - 2, shade)
    rect(x + 1, 14, 2, h - 4, main)
    rect(x + 1, 14, 2, 1, hi)
    if (skin === 1) {
      rect(x + 1, 16, 3, 5, ink)
      rect(x + 1, 16, 2, 4, edge)
      rect(x + 1, 16, 1, 4, hi)
    }
  }
  // Inset glass visor
  box(6, 11, 20, 12, edge, 3)
  box(6, 11, 20, 11, ink, 3)
  box(7, 12, 18, 9, '#1d2135', 3)
  rect(9, 12, 14, 1, '#424061')
  rect(8, 13, 4, 1, '#353655')
  rect(8, 14, 1, 2, '#343355')
  for (const x of [11, 19]) {
    rect(x, 15, 2, 5, shade)
    rect(x, 15, 2, 4, glint)
    rect(x, 15, 2, 2, '#fff')
  }
  rect(8, 19, 2, 1, shade)
  rect(22, 19, 2, 1, shade)
  const badge = model && pin(model)
  if (badge) {
    box(23, 5, 7, 7, ink)
    sprite(24, 6, badge.slice(1), { X: badge[0] })
  }
  const level = levels.indexOf(effort ?? '') + 1
  if (level) {
    box(1, 6, 9, 5, ink)
    rect(2, 7, 7, 3, '#484562')
    rect(2, 7, level, 3, glint)
    rect(2, 7, level, 1, white)
  }
  if (!desk) return
  c.restore()
  // Small silver notebook
  box(25, 26, 22, 11, ink)
  rect(26, 27, 20, 9, '#888ca4')
  rect(26, 27, 20, 1, '#f1f3ff')
  rect(27, 28, 18, 7, '#b5bdd1')
  rect(26, 28, 1, 6, '#cdd7df')
  rect(35, 30, 2, 4, '#f9fcff')
  rect(34, 31, 4, 2, '#f9fcff')
  rect(24, 36, 24, 2, ink)
  rect(25, 36, 22, 1, '#d6e0ec')
  // Desk props
  function cup(x: number) {
    rect(x - 1, 35, 10, 1, '#ae6c4c')
    box(x + 4, 30, 5, 5, ink)
    rect(x + 5, 31, 3, 2, '#ffc982')
    box(x, 29, 7, 7, ink)
    rect(x + 1, 30, 5, 4, '#fdf3d6')
    rect(x + 1, 30, 5, 1, '#884335')
    rect(x + 4, 31, 2, 3, '#d6b28b')
    rect(x + 1, 34, 5, 1, '#c58f6b')
  }
  function books(x: number) {
    rect(x, 30, 13, 6, ink)
    rect(x + 1, 34, 11, 1, hi)
    rect(x + 2, 34, 9, 1, white)
    rect(x + 2, 28, 10, 5, ink)
    rect(x + 3, 29, 8, 3, '#f47262')
    rect(x + 4, 30, 7, 1, white)
  }
  function plant(x: number) {
    sprite(
      x,
      23,
      [
        '.......###.',
        '..##..#lp#.',
        '.#vl##lp#..',
        '.#vll#vp###',
        '..#pv#v#lg#',
        '...##glpp#.',
        '..#vvvv##..',
        '..#######..',
        '..#wwwwb#..',
        '..#wwwwb#..',
        '...#wwb#...',
        '...#wbk#...',
        '...####....',
      ],
      {
        '#': '#402f3d',
        l: '#ade665',
        g: '#71c964',
        v: '#3c985b',
        p: '#286955',
        w: '#fff2d3',
        b: '#e5b081',
        k: '#b06e5e',
      },
    )
  }
  if (skin === 0 || skin === 3) plant(6)
  else if (skin === 2 || skin === 4) books(7)
  else cup(10)
  if (skin === 1) plant(53)
  else if (skin === 4 || skin === 0 || skin === 2) cup(55)
  else books(52)
}
export const Avatar = memo(function Avatar({
  skin = 0,
  size = 32,
  model,
  effort,
}: {
  skin?: number
  size?: number
  model?: string
  effort?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const c = ref.current!.getContext('2d')!
    c.clearRect(0, 0, 32, 27)
    draw(c, skin, false, 0, model, effort)
  }, [skin, model, effort])
  return (
    <canvas
      ref={ref}
      width={32}
      height={27}
      aria-hidden
      style={{ width: size, height: (size * 27) / 32, imageRendering: 'pixelated', flexShrink: 0 }}
    />
  )
})
export const Desk = memo(function Desk({
  skin,
  pulse,
  model,
  effort,
}: {
  skin: number
  pulse?: string
  model?: string
  effort?: string
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const prev = useRef(pulse)
  useLayoutEffect(() => {
    const c = ref.current!.getContext('2d')!
    const paint = (n: number) => {
      c.clearRect(0, 0, 72, 52)
      draw(c, skin, true, n, model, effort)
    }
    paint(0)
    if (!pulse || prev.current === pulse || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    prev.current = pulse
    const timers = [1, 2, 1, 0].map((n, i) => setTimeout(() => paint(n), i * 130))
    return () => timers.forEach(clearTimeout)
  }, [skin, pulse, model, effort])
  return (
    <canvas
      aria-hidden
      ref={ref}
      width={72}
      height={52}
      style={{ width: '100%', display: 'block', imageRendering: 'pixelated' }}
    />
  )
})
