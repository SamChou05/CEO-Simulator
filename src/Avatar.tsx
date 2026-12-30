import { createContext, memo, useContext, useLayoutEffect, useRef } from 'react'
import type { TurnSettings, Worker } from './types'
import { modelFamily, paints, portrait, type Speed } from './modelSprites'
import type { Action } from './spriteActions'

export type SpriteSettings = TurnSettings & { action?: Action }
export const Roster = createContext(new WeakMap<object, SpriteSettings | undefined>())

function drawDesk(
  c: CanvasRenderingContext2D,
  frame: number,
  model?: string,
  effort?: string,
  speed?: Speed,
  action?: Action,
) {
  const { paint, kind } = modelFamily(model)
  const [, shade, main, hi, glint] = paints[paint]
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
  {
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
    if (action === 'thinking' ? frame >= 4 && frame <= 8 : frame === 1) c.translate(0, -1)
    box(6, 24, 20, 11, ink, 3)
    box(7, 24, 18, 8, shade, 2)
    rect(8, 26, 15, 3, main)
    for (const x of [2, 23]) {
      const lift = action === 'working' ? ((frame + (x === 2 ? 0 : 2)) % 4 < 2 ? 2 : 0) : 0
      box(x, 28 - lift + (frame === 2 && !action ? 1 : 0), 7, 7, ink, 2)
      box(x + 1, 29 - lift, 5, 5, main, 1)
      rect(x + 2, 29 - lift, 3, 1, glint)
      rect(x + 1, 32 - lift, 5, 2, shade)
    }
  }
  portrait(c, model, effort, speed, frame, action)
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

  if (['leaf', 'sun', 'llama', 'orbit'].includes(kind)) plant(6)
  else if (['twins', 'hood', 'owl', 'mesa'].includes(kind)) books(7)
  else cup(10)
  if (['hood', 'moon', 'fox', 'radio'].includes(kind)) plant(53)
  else if (['leaf', 'sun', 'orbit', 'twins', 'owl', 'mesa'].includes(kind)) cup(55)
  else books(52)
}

function animate(paint: (phase: number) => void, speed?: Speed) {
  const preference = matchMedia('(prefers-reduced-motion: reduce)')
  if (preference.matches) return
  const interval = speed === 'fast' ? 80 : speed === 'ultrafast' ? 48 : speed === 'flex' ? 215 : 130
  const timers = [1, 2, 3, 4, 5, 6, 7, 0].map((phase, i) =>
    setTimeout(
      () => {
        paint(phase)
        if (!phase) preference.removeEventListener('change', stop)
      },
      (i + 1) * interval,
    ),
  )
  const stop = () => {
    timers.forEach(clearTimeout)
    preference.removeEventListener('change', stop)
    paint(0)
  }
  preference.addEventListener('change', stop)
  return stop
}

// Repaint only a visible, live portrait. The turn can outlast the viewport,
// and motion preferences may change while a tool is still running.
function loop(
  el: HTMLCanvasElement,
  paint: (frame: number, action?: Action) => void,
  action: Action,
  speed?: Speed,
) {
  const preference = matchMedia('(prefers-reduced-motion: reduce)')
  const duration = action === 'thinking' ? 170 : 110
  const interval =
    duration * (speed === 'flex' ? 1.4 : speed === 'fast' ? 0.85 : speed === 'ultrafast' ? 0.7 : 1)
  let visible = false
  let disposed = false
  let frame = 0
  let timer: number | undefined
  function tick() {
    paint(frame, action)
    frame = (frame + 1) % 16
    timer = window.setTimeout(tick, interval)
  }
  function sync() {
    if (visible && !document.hidden && !preference.matches) {
      if (timer === undefined) tick()
    } else {
      window.clearTimeout(timer)
      timer = undefined
      paint(0)
    }
  }
  const observer = new IntersectionObserver(([entry]) => {
    if (disposed) return
    visible = entry.isIntersecting
    sync()
  })
  observer.observe(el)
  document.addEventListener('visibilitychange', sync)
  preference.addEventListener('change', sync)
  return () => {
    disposed = true
    observer.disconnect()
    document.removeEventListener('visibilitychange', sync)
    preference.removeEventListener('change', sync)
    window.clearTimeout(timer)
  }
}

type Subject = Pick<Worker, 'model' | 'effort' | 'nextSettings' | 'run'>

export const Avatar = memo(function Avatar({
  agent,
  ...props
}: SpriteSettings & { agent?: Subject; size?: number; motion?: boolean }) {
  const roster = useContext(Roster)
  let settings: SpriteSettings | undefined = props
  if (agent) {
    // Role templates carry a draft selection. A live agent needs confirmation.
    settings = agent
    if (roster.has(agent)) settings = roster.get(agent)
    else if (agent.nextSettings) settings = roster.get(agent.nextSettings)
    else if ('run' in agent || 'chat' in agent) settings = undefined
  }
  return (
    <Portrait
      motion={props.motion}
      action={settings?.action}
      size={props.size}
      model={settings?.model}
      effort={settings?.effort}
      speed={settings?.speed}
    />
  )
})

const Portrait = memo(function Portrait({
  size = 32,
  model,
  effort,
  speed,
  action,
  motion = true,
}: SpriteSettings & { size?: number; motion?: boolean }) {
  const previouslyActive = useRef(false)
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => {
    const wasActive = previouslyActive.current
    previouslyActive.current = !!action
    const el = ref.current!
    const c = el.getContext('2d')!
    const paint = (phase: number, current?: Action) => {
      c.clearRect(0, 0, 32, 27)
      portrait(c, model, effort, speed, phase, current)
    }
    paint(0)
    if (!motion) return
    if (action) return loop(el, paint, action, speed)
    let stop: (() => void) | undefined
    const replay = () => {
      stop?.()
      stop = animate(paint, speed)
    }
    if (speed && speed !== 'standard' && size >= 30 && !wasActive) replay()
    el.addEventListener('pointerenter', replay)
    return () => {
      el.removeEventListener('pointerenter', replay)
      stop?.()
    }
  }, [model, effort, speed, size, action, motion])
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
  pulse,
  model,
  effort,
  speed,
  action,
}: SpriteSettings & { pulse?: string }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const prev = useRef(pulse)
  useLayoutEffect(() => {
    const c = ref.current!.getContext('2d')!
    const paint = (n: number, current?: Action) => {
      c.clearRect(0, 0, 72, 52)
      drawDesk(c, n, model, effort, speed, current)
    }
    paint(0)
    const fresh = pulse && prev.current !== pulse
    prev.current = pulse
    if (action) return loop(ref.current!, paint, action, speed)
    if (fresh) return animate(paint, speed)
  }, [pulse, model, effort, speed, action])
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
