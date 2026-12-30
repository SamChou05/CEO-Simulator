import { parts, type Canvas } from './spriteEvolution'
import type { Kind } from './spriteThemes'

export type Action = 'thinking' | 'working'

// A sixteen-frame loop. Keep moving details at the rim, leaving the face
// and the current reasoning form visible even on the small map cards.
export function act(kind: Kind, action: Action, frame: number, { stamp, line, dot, seed }: Canvas) {
  const work = action === 'working'
  const f = frame % 16
  const t = (f * Math.PI) / 8
  const bob = Math.round(2 * Math.sin(t))
  const beat = Math.round(2 * Math.cos(2 * t))
  const bounce = Math.abs(Math.sin(t))
  const sweep = Math.round(11 * Math.sin(t))
  const glint = '.2./2W2/.2.'
  const mirror = (image: string) =>
    image
      .split('/')
      .map((row) => [...row].reverse().join(''))
      .join('/')
  const pair = (image: string, y: number, gap = 12, offset = 0) => {
    stamp(image, 16 - gap, y + offset)
    stamp(mirror(image), 16 + gap, y - offset)
  }
  const ring = (image: string, angle = t, clockwise = true) => {
    stamp(image, 16 + 13 * Math.cos(angle), 13 + (clockwise ? 11 : -11) * Math.sin(angle))
  }
  const drift = (image: string, count: number, up = true) => {
    for (let j = 0; j < count; j++) {
      const step = (f + Math.floor((16 * j) / count)) % 16
      const y = 3 + step * 1.3
      stamp(image, (j % 2 ? 27 : 4) + Math.sin(step * 0.7 + j) * 2, up ? 26 - y : y)
    }
  }
  const arc = (image: string, height = 8, top = false) => {
    const y = height * bounce
    stamp(image, 16 + 12 * Math.cos(t), top ? 3 + height - y : 23 - y)
  }
  const beam = (x: number, y: number, xx: number, yy: number) => {
    line(x, y, xx, yy, '0', 1)
    line(x, y, xx, yy, '2')
  }
  switch (kind) {
    case 'astra': {
      // Trace a small star chart, then sling a comet along its arc.
      const stars: [number, number][] = [
        [2, 11],
        [7, 4],
        [15, 2],
        [23, 6],
        [29, 3],
      ]
      if (work) {
        for (let i = 5; i >= 0; i--) {
          const u = (f - i + 16) % 16
          const x = 1 + u * 1.9,
            y = 2 + (u - 8) ** 2 / 6
          if (!i) stamp(seed, x, y)
          else dot(x, y, i < 3 ? 'I' : 'V', i === 1 ? 1 : 0)
        }
        ring(glint, t + Math.PI)
      } else {
        for (let i = 0; i < 5; i++) {
          const [x, y] = stars[i]
          if (i && f >= i * 3) beam(...stars[i - 1], x, y)
          if (f >= i * 3) stamp(Math.floor(f / 3) === i ? seed : glint, x, y)
          else dot(x, y, 'V')
        }
      }
      break
    }
    case 'sol':
      if (work) {
        // Plasma loops leap from opposite limbs.
        for (const side of [-1, 1]) {
          const a = (f + (side < 0 ? 8 : 0)) % 16
          const x = 16 + side * (9 + 5 * Math.sin((a * Math.PI) / 16))
          const y = 19 - a
          beam(16 + 9 * side, 16, x, y)
          stamp(parts.fire, x, y)
        }
        stamp(glint, 16 + sweep, 3)
      } else {
        ring('OOO/OYYYO/OYYYO/OOO')
        ring('OOO/OYYYO/OYYYO/OOO', t + Math.PI)
      }
      break
    case 'terra':
      if (work) {
        for (let i = 0; i < 4; i++) {
          const growth = (f + 4 * i) % 16,
            x = 4 + 8 * i
          line(x, 24, x, 24 - growth / 3, 'J', 1)
          stamp(growth > 10 ? parts.petals : seed, x, 23 - growth / 3)
        }
      } else {
        stamp(parts.cloud, 16 + sweep, 4 + bob)
        stamp(seed, 16 - sweep, 23)
      }
      break
    case 'luna':
      if (work) {
        for (let j = 0; j < 3; j++) ring(seed, -t + (j * 2 * Math.PI) / 3)
      } else {
        const phases = [seed, '..11/.122/1122/.122/..11', parts.ball, '11../221./2211/221./11..']
        stamp(phases[Math.floor(f / 4)], 16 + sweep, 4)
        pair(glint, 14, 13, bob)
      }
      break
    case 'reserve':
      if (work) for (let i = 0; i < 4; i++) ring(parts.shard, t + (i * Math.PI) / 2, false)
      else {
        ring(seed)
        ring(glint, t + 0.6)
        ring(glint, t - 0.6)
      }
      break
    case 'hood':
      if (work) {
        for (let i = 0; i < 6; i++)
          stamp((f + i * 3) % 8 < 2 ? '22/11' : '11/00', 6 + i * 4, 23 - ((i + f) % 2))
        stamp('2222', 5 + f * 1.4, 4)
      } else pair(parts.code, 12, 11 + bob)
      break
    case 'spark':
      if (work) {
        pair(parts.bolt, 13, 12, beat * 3)
        stamp(glint, 16 + sweep, 22)
      } else ring(parts.bolt, -t)
      break
    case 'orbit':
      if (work) {
        pair(parts.fin, 15, 12, beat)
        drift(glint, 3)
      } else drift(seed, 3)
      break
    case 'crystal':
      if (work) {
        pair(parts.shard, 11, 12, beat * 2)
        ring(glint, -t)
      } else {
        pair(glint, 14, 12, bob)
        stamp(seed, 16, 5 + bob)
      }
      break
    case 'sprout':
      if (work) drift(parts.petals, 5, false)
      else {
        stamp(parts.bud, 16 + bob, 5 + beat)
        stamp(seed, 5, 17 + bob)
      }
      break
    case 'shell':
      if (work) {
        pair(parts.fin, 12 + bob, 12 + beat)
        stamp(parts.shell, 16 + sweep, 22)
      } else ring(parts.shell, t, true)
      break
    case 'keys':
      if (work)
        for (let i = 0; i < 4; i++)
          stamp((i + f) % 4 ? '111/121/000' : '222/222', 8 + i * 5, 22 + ((i + f) % 3))
      else pair(parts.rail, 13, 12, bob * 3)
      break
    case 'owl':
      if (work) pair(parts.wing, 12 + beat * 2, 11 + beat)
      else stamp(parts.lens, 16 + sweep, 5 + Math.abs(sweep) / 3)
      break
    case 'crown':
      if (work) pair(parts.claw, 13, 12, 4 * beat)
      else {
        pair(parts.claw, 18 + bob, 11)
        stamp(seed, 16 + sweep, 3)
      }
      break
    case 'sun':
      if (work) {
        stamp(parts.scroll, 4, 13 + bob)
        drift(parts.note, 3)
      } else arc(parts.petals, 6, true)
      break
    case 'leaf':
      if (work) {
        beam(3, 23, 4 + f * 1.5, 23)
        stamp(parts.brush, 5 + f * 1.5, 20 + beat)
      } else drift(seed, 3, false)
      break
    case 'twins':
      if (work) {
        ring(parts.shard)
        ring(parts.lens, Math.PI - t)
      } else {
        pair(seed, 13, 12, sweep * 0.8)
        pair(glint, 13, 13, -sweep * 0.8)
      }
      break
    case 'flash':
      if (work) {
        stamp(parts.bolt, 3 + f * 1.7, 4 + beat)
        stamp(parts.bolt, 29 - f * 1.7, 22 - beat)
      } else pair(parts.wing, 10 + bob, 12)
      break
    case 'star':
      if (work) {
        drift(parts.plume, 3)
        ring(glint)
      } else arc(seed, 10, true)
      break
    case 'bandit':
      if (work) {
        pair(parts.cutlass, 12 + beat * 2, 11 + bob)
        stamp(glint, 16 + sweep, 22)
      } else stamp(seed, 16 + sweep, 4 + beat)
      break
    case 'whale':
      if (work) {
        // A spout splits into two falling droplets.
        for (const side of [-1, 1])
          for (let i = 0; i < 2; i++) {
            const n = (f + i * 8) % 16
            stamp('.I./ITI/.T.', 16 + side * n, 2 + (n - 5) ** 2 / 7)
          }
      } else {
        drift('.II./I..I/.II.', 4)
        stamp(parts.cloud, 16 + bob, 4)
      }
      break
    case 'dolphin':
      if (work) {
        arc(parts.ball, 12, true)
        pair(parts.fin, 16 + beat)
      } else {
        ring(parts.fin, -t)
        stamp(seed, 16 + sweep, 23)
      }
      break
    case 'llama':
      if (work) {
        drift(parts.cloud, 2)
        pair(parts.ear, 6, 10, beat)
      } else pair(parts.ear, 6 + bob, 9 + beat)
      break
    case 'mesa':
      if (work) for (let i = 0; i < 3; i++) stamp(parts.wind, 2 + ((f * 2 + i * 9) % 29), [4, 20, 23][i])
      else {
        stamp(parts.wind, 16 + sweep, 4)
        stamp(seed, 16 - sweep, 22)
      }
      break
    case 'forge':
      if (work) {
        stamp(parts.cutlass, 5, 12 + 5 * bounce)
        stamp(parts.fire, 5, 21)
        drift(glint, 3)
      } else pair(parts.fire, 20 + bob, 11, beat)
      break
    case 'fox':
      if (work) {
        pair(parts.plume, 14, 12, beat * 3)
        arc(parts.brush, 4, true)
      } else pair(seed, 9 + bob, 10 + beat)
      break
    case 'moon':
      if (work) {
        stamp(parts.cloud, 16 + sweep, 22)
        ring(parts.lens, -t)
      } else {
        stamp(seed, 16 + bob, 4)
        arc(parts.cloud, 3)
      }
      break
    case 'tower':
      if (work) for (let i = 0; i < 4; i++) stamp(parts.tower, 4 + 8 * i, 24 - ((f + 4 * i) % 16) / 3)
      else {
        stamp(parts.scroll, 4, 12 + bob)
        stamp(seed, 27, 12 - bob)
      }
      break
    case 'radio':
      if (work) {
        pair(parts.speaker, 13, 12, beat)
        drift(parts.note, 4)
      } else {
        ring(parts.note, t)
        ring(glint, t + Math.PI)
      }
      break
    case 'rabbit':
      if (work) {
        arc(parts.ball, 7)
        pair(parts.ear, 6 + beat, 8)
      } else {
        stamp(seed, 16 + bob, 3)
        stamp(parts.ball, 16 + sweep, 23)
      }
      break
    case 'frog':
      if (work) {
        arc(parts.bud, 9, true)
        pair(parts.petals, 20, 11, bob)
      } else {
        pair(seed, 20 + bob, 10 + beat)
        stamp(glint, 4, 6 + bob)
      }
      break
    case 'nova':
      if (work) {
        pair(parts.fire, 18, 11 + beat, bob)
        ring(parts.plume, -t)
      } else {
        ring(seed, -t)
        ring(parts.fire, Math.PI - t)
      }
      break
    case 'diver':
      if (work) {
        ring(parts.signal, t)
        pair(parts.lens, 14, 12, beat * 2)
      } else {
        stamp(parts.lens, 4, 12 + sweep * 0.7)
        drift(glint, 2)
      }
      break
    case 'mantis':
      if (work) {
        pair(parts.cutlass, 12, 11 + beat, bob * 3)
        pair(glint, 21, 10, beat)
      } else {
        pair(seed, 6 + bob, 9)
        stamp(parts.bud, 16 + sweep, 22)
      }
      break
    case 'pup':
      if (work) {
        arc(parts.bone, 9, true)
        pair(seed, 21, 10, beat)
      } else {
        stamp(parts.bone, 16 + sweep, 22)
        stamp(glint, 26, 6 + bob)
      }
      break
    case 'bot':
      if (work) pair(parts.rail, 13, 12, sweep * 0.7)
      else ring(seed)
      break
    default:
      return kind satisfies never
  }
}
