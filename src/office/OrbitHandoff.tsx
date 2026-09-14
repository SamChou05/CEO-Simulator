import { useId, useLayoutEffect, useRef, useState } from 'react'
import { Play, SkipForward } from 'lucide-react'
import type { Panel, Project } from '../types'
import { unique } from '../records'
import type { routeLayout } from './layout'
import { flightMs } from './traffic'
import './orbit-handoff.css'

type Paths = ReturnType<typeof routeLayout>

// Follow the seed's history reference, never just the latest exchange on a
// pair of desks. An edited demo can contain additional handoffs either way.
function sample(p: Project, paths: Paths) {
  if (!p.demo || p.id !== 'demo' || p.activityStale) return
  const events = p.events.filter(
    (e) => e.kind === 'handoff' && e.worker === 'Fern' && e.detail === 'src/types/user.ts',
  )
  if (events.length !== 1) return
  const m = unique(p.messages, events[0].ref)
  if (
    !m ||
    m.kind !== 'handoff' ||
    m.from !== 'Fern' ||
    m.to !== 'Nova' ||
    m.files !== events[0].detail ||
    m.createdByUser ||
    m.dismissed ||
    m.failed ||
    (m.state !== 'received' && m.state !== 'acted')
  )
    return
  for (const { links, route } of paths) {
    const link = links.find((item) => item.message === m)
    if (link) return { link, path: route.d, reverse: links[0].a !== m.from }
  }
}

const reduced = '(prefers-reduced-motion: reduce)'

// Presentation only. The arrow follows the displayed path without publishing
// a synthetic event, changing a receipt, or participating in live traffic.
export function useOrbitHandoff(p: Project, paths: Paths, motion: boolean, open: (panel: Panel) => void) {
  const demo = sample(p, paths)
  const [playing, play] = useState<string>()
  const description = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const active = playing && motion && demo?.link.key === playing
  useLayoutEffect(() => {
    if (!playing) return
    const cancel = () => play(undefined)
    const media = matchMedia(reduced)
    if (!active || media.matches || document.hidden) return cancel()
    media.addEventListener('change', cancel)
    document.addEventListener('visibilitychange', cancel)
    window.addEventListener('pagehide', cancel)
    return () => {
      media.removeEventListener('change', cancel)
      document.removeEventListener('visibilitychange', cancel)
      window.removeEventListener('pagehide', cancel)
    }
  }, [playing, active])
  if (!demo) return {}
  const { link, path, reverse } = demo
  function inspect() {
    play(undefined)
    if (!document.hidden && document.activeElement === trigger.current) open(link.target)
  }
  return {
    control: (
      <div className="orbit-handoff">
        <button
          ref={trigger}
          type="button"
          aria-haspopup="dialog"
          aria-describedby={description}
          title="Open this sample receipt without sending a message or starting a turn"
          onBlur={() => play(undefined)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && active) {
              event.preventDefault()
              play(undefined)
            }
          }}
          onClick={(event) => {
            event.currentTarget.focus({ preventScroll: true })
            if (active || !motion || matchMedia(reduced).matches) inspect()
            else play(link.key)
          }}
        >
          {active ? <SkipForward size={14} aria-hidden /> : <Play size={14} aria-hidden />}
          {active ? 'Show sample receipt' : 'Play sample handoff'}
        </button>
        <span id={description}>{link.heading}</span>
        <small>Replay only · No agent turns</small>
      </div>
    ),
    flight: active && (
      <svg className="orbit-flight" width="100%" height="100%" aria-hidden>
        <circle
          r={12}
          onAnimationEnd={inspect}
          style={{
            offsetPath: 'path("' + path + '")',
            offsetRotate: reverse ? 'reverse' : 'auto',
            animationDirection: reverse ? 'reverse' : 'normal',
            animationDuration: flightMs + 'ms',
          }}
        />
      </svg>
    ),
  }
}
