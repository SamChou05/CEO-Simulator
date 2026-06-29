import { memo, useLayoutEffect, useRef } from 'react'

// One logical pixel is one canvas pixel. Keep the aspect of the furniture
// independent of the room width and the positions of the workers above it.
const minimumHeight = 360
const ink = '#684c50',
  wood = '#c98354',
  top = '#ffd598'
const bookColors = [
  ['#984f50', '#ed8864', '#ffb18b'],
  ['#567578', '#75b7a5', '#a1dfc2'],
  ['#866056', '#efaf59', '#ffe096'],
  ['#485574', '#778bc3', '#b5bbe2'],
  ['#875775', '#bd7c9a', '#f3b2bb'],
  ['#837465', '#eadcb9', '#fff5d8'],
]

function room(ctx: CanvasRenderingContext2D, W: number, H: number, night: boolean) {
  let seed = 93
  function random(n: number) {
    seed = (seed * 16807) % 2147483647
    return Math.floor((seed / 2147483647) * n)
  }
  // Keep the windows luminous while evening shadows cool the rest of the room.
  const evening: Record<string, string> = {
    '#f9e6c9': '#37374d',
    '#f9e5c5': '#36364b',
    '#f7e1c1': '#37364a',
    '#f8e4c5': '#39394d',
    '#f8e3c3': '#38374b',
    '#f7e3c6': '#39384d',
    '#e8cda8': '#29293e',
    '#fff1d6': '#404057',
    '#ffedcf': '#414059',
    '#e3c49f': '#2a2a41',
    '#e3ba8639': '#22213450',
    '#fff5df6c': '#776c9033',
    '#efcfaa': '#302f46',
    '#ffe8c9': '#403f53',
    '#f5dfc5': '#655f80',
    '#edd1b7': '#514f6e',
    '#ecc5a4': '#595371',
    '#d5a688': '#433f58',
    '#ffe0b8': '#777093',
    '#93d4f6': '#25285a',
    '#a3ddfb': '#393970',
    '#b7e5fb': '#534f91',
    '#cef0ff': '#7f73bc',
    '#a9c8e1': '#4d4a7f',
    '#86aaca': '#353660',
    '#7797b9': '#272749',
    '#badeee': '#ffcf83',
    '#83bbac': '#3b5366',
    '#5fa683': '#2e4658',
    '#458676': '#233450',
    '#abe39d': '#44617b',
    '#90cc75': '#49657a',
    '#65ad65': '#355367',
    '#fffbd9': '#60598f',
    '#ffffff26': '#9089dd19',
    '#fff9de': '#cbb9df',
    '#fff7dd': '#9584ae',
    '#edcfb1': '#756490',
  }
  function box(x: number, y: number, w: number, h: number, color: string) {
    ctx.fillStyle = night ? evening[color] || color : color
    ctx.fillRect(x, y, w, h)
  }
  function bevel(x: number, y: number, w: number, h: number, color: string, edge = 1) {
    box(x + edge, y, w - edge * 2, h, color)
    box(x, y + edge, w, h - edge * 2, color)
  }
  function art(x: number, y: number, colors: Record<string, string>, pixels: string[], mirror = false) {
    pixels.forEach((row, i) =>
      [...row].forEach((c, j) => {
        if (colors[c]) box(x + (mirror ? row.length - j - 1 : j), y + i, 1, 1, colors[c])
      }),
    )
  }
  function shadow(x: number, y: number, w: number) {
    bevel(x - 2, y - 6, w + 6, 8, '#83443720', 2)
    bevel(x, y - 5, w + 1, 6, '#83443730')
  }
  function floor() {
    const planks = ['#f9e6c9', '#f9e5c5', '#f7e1c1', '#f8e4c5', '#f8e3c3', '#f7e3c6']
    for (let y = 60; y < H; y += 12) {
      // Anchor each row so that resizing only reveals more floor at the edge.
      seed = 4853 * y + 93
      let x = -random(80)
      while (x < W) {
        const w = 66 + random(44)
        box(x, y, w, 12, '#e8cda8')
        box(x + 1, y, w - 1, 11, planks[random(planks.length)])
        box(x + 1, y, w - 1, 1, '#fff1d6')
        box(x + 1, y + 1, 1, 10, '#ffedcf')
        box(x + 2, y + 11, 3, 1, '#e3c49f')
        box(x + w - 4, y + 11, 3, 1, '#e3c49f')
        for (let i = 0; i < 5; i++) {
          const a = x + 3 + random(w - 19),
            b = y + 2 + random(8)
          box(a, b, 3 + random(13), 1, i % 2 ? '#e3ba8639' : '#fff5df6c')
        }
        if (random(4) === 0) {
          const a = x + 9 + random(w - 30),
            b = y + 4 + random(5)
          box(a - 4, b, 13, 1, '#efcfaa')
          box(a, b - 1, 5, 3, '#efcfaa')
          box(a + 1, b, 3, 1, '#ffe8c9')
        }
        x += w
      }
    }
    box(0, 60, W, 10, '#93492010')
    box(0, 60, W, 5, '#93492020')
    box(0, 60, W, 3, '#93492030')
  }
  function wall() {
    box(0, 0, W, 60, '#f5dfc5')
    box(0, 0, W, 3, '#edd1b7')
    box(0, 36, W, 23, '#ecc5a4')
    for (let x = 0; x < W; x += 13) {
      box(x, 39, 1, 16, '#d5a688')
      box(x + 1, 39, 1, 16, '#ffe0b8')
    }
    box(0, 35, W, 5, '#d09c77')
    box(0, 36, W, 1, '#ffdeb0')
    box(0, 37, W, 1, '#eeb78a')
    box(0, 53, W, 7, '#996750')
    box(0, 54, W, 1, '#ffcd8d')
    box(0, 55, W, 3, '#d99660')
    box(0, 58, W, 1, '#bc784f')
  }
  function skyline(x: number, w: number, side: number) {
    seed = side ? 9074 : 8253
    ctx.save()
    ctx.beginPath()
    ctx.rect(x, 4, w, 38)
    ctx.clip()
    box(x, 4, w, 38, '#93d4f6')
    box(x, 12, w, 25, '#a3ddfb')
    box(x, 18, w, 18, '#b7e5fb')
    box(x, 24, w, 12, '#cef0ff')
    function cloud(a: number, b: number) {
      bevel(a - 9, b - 3, 40, 5, '#e1f5ff')
      bevel(a - 4, b - 6, 33, 7, '#fffef1', 2)
      bevel(a + 3, b - 10, 14, 8, '#fffef1', 2)
      box(a + 5, b - 11, 9, 3, '#fffef1')
      bevel(a + 12, b - 8, 10, 5, '#fffef1')
      box(a - 14, b, 48, 1, '#fffef1')
      box(a - 19, b - 2, 6, 1, '#effbff')
      box(a + 33, b - 4, 8, 1, '#effbff')
    }
    if (night) {
      for (let i = 0; i < w / 4; i++)
        box(x + random(w), 5 + random(16), 1, 1, i % 3 === 0 ? '#fffbe2' : '#888dda')
      if (side) {
        const left = x + Math.floor(w * 0.47)
        bevel(left, 9, 10, 10, '#fff2ce', 3)
        bevel(left + 4, 8, 8, 8, '#313167', 3)
      }
    } else {
      cloud(x + (side ? 21 : 4), 17)
      cloud(x + w - (side ? 12 : 35), 21)
    }
    for (let a = x; a < x + w;) {
      const b = 24 + random(9),
        bw = 4 + random(10)
      box(a, b, bw, 42 - b, '#a9c8e1')
      box(a + 1, b - 2, 3, 3, '#a9c8e1')
      a += bw + random(3)
    }
    for (let a = x - 3; a < x + w;) {
      const b = 27 + random(10) - (random(5) === 0 ? 6 : 0),
        bw = 6 + random(9)
      box(a, b, bw, 42 - b, '#86aaca')
      box(a + bw - 3, b, 3, 42 - b, '#7797b9')
      box(a + 1, b - 2, 4, 3, '#86aaca')
      if (random(4) === 0) box(a + 3, b - 5, 1, 5, '#7797b9')
      for (let i = a + 1; i < a + bw - 3; i += 3)
        for (let j = b + 2; j < 38; j += 3) box(i, j, 2, 1, night && (i + j) % 7 > 2 ? '#505282' : '#badeee')
      a += bw + 2 + random(8)
    }
    // Three layers of trees with a broken silhouette over the skyline.
    for (let n = 0; n < 3; n++) {
      for (let a = x - 7; a < x + w; a += 3 + random(6)) {
        const b = 33 + n * 4 - random(5) - (a < x + 12 || a > x + w - 23 ? 5 : 0)
        const dark = ['#83bbac', '#5fa683', '#458676'][n]
        const light = ['#abe39d', '#90cc75', '#65ad65'][n]
        bevel(a, b, 12, 16, dark, 2)
        bevel(a + 2, b - 1, 7, 4, light)
        box(a + 1, b + 2, 4, 2, light)
        box(a + 6, b + 4, 3, 1, light)
      }
    }
    for (let a = x + 15; a < x + w; a += 44) {
      for (let b = 0; b < 36; b++) {
        box(a - b, 4 + b, 8, 1, '#ffffff26')
        box(a - b + 10, 4 + b, 3, 1, '#ffffff26')
      }
    }
    ctx.restore()
  }
  function windowAt(x: number, w: number, side: number) {
    box(x - 2, 0, w + 5, 48, '#c28e7766')
    box(x - 4, 44, w + 10, 5, '#bd806e55')
    box(x - 2, 0, w + 4, 44, '#90665c')
    box(x - 1, 0, w + 2, 44, '#fff9de')
    box(x + 1, 0, w - 2, 43, '#c6977c')
    skyline(x + 2, w - 4, side)
    box(x + 2, 3, w - 4, 3, '#44577535')
    box(x + 2, 4, 2, 38, '#44577535')
    const panes = Math.max(3, Math.round(w / 36))
    for (let i = 1; i < panes; i++) {
      const a = x + Math.round((w * i) / panes)
      box(a - 2, 3, 5, 40, '#57789940')
      box(a - 1, 3, 3, 40, '#99786b')
      box(a - 1, 3, 2, 40, '#fff7dd')
      box(a, 3, 1, 40, '#edcfb1')
    }
    box(x + 1, 0, w - 2, 3, '#fff1d5')
    box(x, 3, w, 1, '#a67660')
    box(x - 4, 42, w + 8, 5, '#9f6550')
    box(x - 3, 43, w + 6, 1, '#fff0c4')
    box(x - 3, 44, w + 6, 1, '#f8c78a')
    box(x - 3, 45, w + 6, 1, '#da965f')
    // Broken highlights from the window frame fade gently into the floor.
    for (let n = 0; n < 96; n++) {
      const opacity = 0.34 * (1 - n / 96)
      const a = x - Math.floor(n * 0.54)
      ctx.globalAlpha = opacity
      for (let i = 0; i < panes; i++)
        box(a + Math.round((w * i) / panes), n + 60, Math.round(w / panes) - 4, 1, '#fffbd9')
    }
    ctx.globalAlpha = 1
  }

  function clock(x: number, y: number) {
    const ring = (cx: number, cy: number, r: number, c: string) => {
      for (let b = -r; b <= r; b++) {
        const a = Math.round(Math.sqrt((r + 0.34) ** 2 - b * b))
        box(cx - a, cy + b, a * 2 + 1, 1, c)
      }
    }
    ring(x + 1, y + 2, 10, '#c7907b70')
    ring(x, y, 10, '#634b50')
    ring(x, y, 9, '#ba7453')
    ring(x, y - 1, 8, '#e9a35d')
    ring(x, y, 8, '#9f6251')
    ring(x, y, 7, '#fff8df')
    for (const d of [-6, 6]) {
      box(x + d, y, 1, 1, ink)
      box(x, y + d, 1, 1, ink)
    }
    box(x, y - 5, 1, 6, ink)
    box(x - 1, y - 1, 2, 2, ink)
    box(x - 2, y - 2, 1, 1, ink)
    box(x - 4, y - 3, 2, 1, ink)
    box(x, y, 1, 1, '#e6724e')
  }
  function picture(x: number, y: number, w: number, h: number) {
    box(x + 1, y + 2, w, h, '#bc887460')
    box(x, y, w, h, ink)
    box(x + 1, y + 1, w - 2, h - 2, wood)
    box(x + 2, y + 2, w - 4, h - 4, '#fff4d5')
    box(x + 4, y + 4, w - 8, h - 8, '#ffbf8f')
    bevel(x + w - 14, y + 6, 7, 7, '#fff5b9', 2)
    for (let a = 4; a < w - 4; a++) {
      const b = Math.floor(7 - Math.abs(a - w * 0.64) * 0.7)
      const c = Math.floor(10 - Math.abs(a - w * 0.29) * 0.67)
      if (b > 0) box(x + a, y + h - 4 - b, 1, b, '#9d7c99')
      if (c > 0) box(x + a, y + h - 4 - c, 1, c, '#646889')
      box(x + a, y + h - 6, 1, 2, '#4b4968')
    }
  }
  function bookcase(x: number, y: number, w: number, rows: number) {
    const h = rows * 13 + 7
    shadow(x, y, w)
    box(x, y - h, w, h, ink)
    box(x + 1, y - h + 1, w - 2, h - 3, '#d58956')
    box(x + 1, y - h + 1, 1, h - 3, '#f8b571')
    box(x - 1, y - h, w + 2, 5, ink)
    box(x, y - h + 1, w, 2, top)
    box(x, y - h + 3, w, 1, wood)
    for (let row = 0; row < rows; row++) {
      const b = y - h + 16 + row * 13
      box(x + 3, b - 11, w - 6, 11, '#83534b')
      box(x + 3, b, w - 6, 1, '#ffbf79')
      box(x + 3, b + 1, w - 6, 1, '#b16b49')
      let a = x + 4
      while (a <= x + w - 7) {
        if (random(5) === 0 && x + w - a > 15) {
          for (let z = 0; z < 3; z++) {
            const colors = bookColors[random(6)]
            box(a + (z % 2), b - z * 3 - 3, 10, 3, colors[1])
            box(a + 1 + (z % 2), b - z * 3 - 2, 8, 1, '#ffedbf')
          }
          a += 12
        } else {
          const colors = bookColors[random(6)],
            size = 6 + random(5),
            bw = 2 + random(2)
          box(a, b - size, bw, size, colors[0])
          box(a, b - size, bw - 1, size - 1, colors[1])
          box(a, b - size + 1, bw - 1, 1, colors[2])
          if (size > 8) box(a, b - 3, bw - 1, 1, colors[2])
          a += bw + random(2)
        }
      }
    }
    return y - h
  }
  const green = { o: '#36544b', d: '#386b53', g: '#55995b', l: '#92c95d', s: '#c6e57a' }
  function plant(x: number, y: number, mirrored = false) {
    shadow(x - 10, y, 20)
    const pot = { o: ink, d: '#b87858', b: '#e79960', l: '#ffc077', h: '#ffe3a1', e: '#66403e' }
    art(x - 10, y - 14, pot, [
      '..oooooooooooooooo..',
      '.oeeeeeeeeeeeeeeeeo.',
      'ohhlllllllllllllbbbo',
      'ohhlllllllllllllbbbo',
      'obbbbbbbbbbbbbbbbddo',
      '.oooooooooooooooooo.',
      '..odbbbbbbbbbbbddo..',
      '..obllbbbbbbbbbddo..',
      '..obllbbbbbbbbbddo..',
      '..obllbbbbbbbbbddo..',
      '...olbbbbbbbbbddo...',
      '...olbbbbbbbbbddo...',
      '...oddddddddddddo...',
      '....oooooooooooo....',
    ])
    box(x - 1, y - 32, 2, 20, green.o)
    const leaf = [
      '.........oooo..',
      '......ooolllgoo',
      '....oolllgggggo',
      '...ollgggdddodo',
      '..olgllgddggoo.',
      '.olgggddgggo...',
      '.ogggddggggo...',
      'ogggdgggggo....',
      'ogddggdgoo.....',
      'oddgggoo.......',
      'odoooo.........',
    ]
    const frond = [
      '....ooooooo......',
      '..oolllggggooo...',
      '.olssllgdddgggo..',
      'olllgddggggggggo.',
      'oggddggggddggggo.',
      'odgggggddddddggo.',
      'ooodddooooooddgo.',
      '...ooo......oddo.',
      '............odddo',
      '.............oddo',
      '..............ooo',
    ]
    art(
      x - 8,
      y - 43,
      green,
      [
        '....ooo........',
        '....ollo.......',
        '....osloo......',
        '....oslllo.....',
        '....olggggo....',
        '....olgdggo....',
        '.....ogddgo....',
        '......odggo....',
        '.......ooo.....',
      ],
      mirrored,
    )
    art(x, y - (mirrored ? 34 : 38), green, leaf)
    art(x - 15, y - (mirrored ? 38 : 34), green, leaf, true)
    art(x - 3, y - 30, green, frond)
    art(x - 17, y - 26, green, frond, true)
    art(x + 1, y - 23, green, frond)
    art(x - 10, y - 21, green, [
      '.....ooooooo..',
      '...oolllggggo.',
      '..olsllgggdgo.',
      '.ollgggddggo..',
      '.ogggddgggo...',
      'ogggdgggdo....',
      'ogddggdoo.....',
      'oddgdgo.......',
      'oddgoo........',
      '.ooo..........',
    ])
    art(x - 1, y - 26, green, leaf)
  }
  function sprout(x: number, y: number, flower = false) {
    art(x - 7, y - 15, { ...green, w: '#fff5d8', b: ink, t: '#c8aa94' }, [
      '.....ooo.......',
      '.....olgo......',
      '..oo.oggo..oo..',
      '.olsoggooolgo..',
      '.oggggoolggoo..',
      '..odgoggggdo...',
      '....ogodoo.....',
      '..bbbbbbbbbb...',
      '..bwwwwwwwtb...',
      '..bttttttttb...',
      '...bwwwwwtb....',
      '...bwwwwwtb....',
      '...bwwwwttb....',
      '....bttttb.....',
      '.....bbbb......',
    ])
    if (flower)
      art(x - 4, y - 17, { p: '#da5f56', s: '#ff9b62', y: '#ffef95' }, [
        '..ss..pp.',
        'sssypsspp',
        'spsypsys.',
        '..pp..p..',
      ])
  }
  function cooler(x: number, y: number) {
    shadow(x, y, 20)
    bevel(x, y - 29, 20, 29, '#5a5064')
    bevel(x + 1, y - 28, 18, 26, '#b9b5c0')
    box(x + 2, y - 28, 14, 25, '#eee5da')
    box(x + 2, y - 28, 14, 2, '#fff7e0')
    box(x + 3, y - 24, 13, 10, '#8a8291')
    box(x + 4, y - 21, 11, 5, '#c5c1c1')
    box(x + 3, y - 15, 13, 1, '#726b7d')
    box(x + 5, y - 24, 4, 2, '#fa796a')
    box(x + 10, y - 24, 4, 2, '#6693c8')
    for (const a of [6, 11]) box(x + a, y - 22, 2, 2, '#5a5064')
    for (const b of [6, 8]) box(x + 5, y - b, 9, 1, '#b7b6bd')
    bevel(x + 2, y - 45, 16, 15, '#485c80', 2)
    bevel(x + 3, y - 44, 14, 13, '#77bddc', 2)
    box(x + 5, y - 43, 10, 1, '#cef1f2')
    box(x + 3, y - 40, 14, 7, '#5da0d9')
    box(x + 5, y - 40, 2, 6, '#bff1f2')
    box(x + 8, y - 40, 7, 1, '#9de1f1')
    box(x + 4, y - 33, 12, 1, '#5889c3')
    box(x + 5, y - 31, 10, 2, '#485c80')
  }
  function cat(x: number, y: number) {
    shadow(x - 13, y, 26)
    art(
      x - 13,
      y - 14,
      { o: '#714449', a: '#de8044', b: '#ffb75f', c: '#fff1d1', d: '#b96645', p: '#f29b7a' },
      [
        '..o.........o..............',
        '.obo..oooo.obo.............',
        '.obboobabbobbo.oooooo......',
        '.obpbbbabbbbpoobbaaaboo....',
        '.obbbbabbabbbbodbbbabbao...',
        'obbbbbbabbabbbobdbbbbbbao..',
        'obbbbbbbbbbbbbobbbbbbbbbo..',
        'obbboobbcbboobboobbbbbbbo..',
        'obppbbccpccbbppoobbbbbbao..',
        '.obbbcccocccbboobbbbaaaao..',
        '..oaccccccccaaooooooaoaoo..',
        '...ooaaaaaaaoobbbbbbbbboo..',
        '.....oooooooaaaaaaaaaoo....',
        '............ooooooooo......',
      ],
    )
  }
  const middle = Math.floor(W / 2)
  const margin = 52,
    opening = middle - margin - 52
  floor()
  wall()
  windowAt(margin, opening, 0)
  windowAt(W - margin - opening, opening, 1)
  seed = 76283
  picture(W - 42, 6, 29, 25)
  clock(middle, 14)
  const shelf = bookcase(middle - 34, 66, 68, 1)
  sprout(middle - 24, shelf, true)
  sprout(middle + 23, shelf)
  for (let n = 0; n < 3; n++) {
    const a = middle - 10 + (n % 2) * 2,
      b = shelf - (n + 1) * 3
    box(a, b, 15, 3, bookColors[n][0])
    box(a + 1, b + 1, 13, 1, '#fce6ad')
  }
  bookcase(4, 66, 35, 4)
  plant(38, 79)
  plant(W - 22, 74, true)
  const extra = H - minimumHeight
  const midpoint = Math.round(extra * 0.54)
  cooler(4, 195 + midpoint)
  const narrow = W < 430
  bookcase(W - (narrow ? 26 : 32), 197 + midpoint, narrow ? 23 : 29, 2)
  sprout(W - (narrow ? 15 : 18), 164 + midpoint, true)
  plant(narrow ? 12 : 19, 315 + extra, true)
  cat(W - (narrow ? 18 : 24), 313 + extra)
  if (night) {
    box(0, 0, W, 60, '#1a123235')
    box(0, 60, W, H - 60, '#0e0b251c')
  }
}

export const OfficeArt = memo(function OfficeArt({ night = false }: { night?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    function paint() {
      if (!canvas.clientWidth || !canvas.clientHeight) return
      const ratio = canvas.clientWidth / canvas.clientHeight
      const width = Math.max(340, Math.round(minimumHeight * ratio))
      const H = Math.max(minimumHeight, Math.round(width / ratio))
      if (canvas.width === width && canvas.height === H) return
      canvas.width = width
      canvas.height = H
      room(canvas.getContext('2d')!, width, H, night)
    }
    paint()
    const observer = new ResizeObserver(paint)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [night])
  return (
    <canvas
      aria-hidden="true"
      ref={ref}
      style={{
        position: 'absolute',
        inset: 0,
        width: '100%',
        height: '100%',
        display: 'block',
        imageRendering: 'pixelated',
        pointerEvents: 'none',
      }}
    />
  )
})
