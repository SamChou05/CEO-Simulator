import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { blocksWorker } from '../model'
import { uniqueById } from '../records'
import type { Project } from '../types'
import type { Pair } from './connections'

// The activity feed is a rolling history. A receipt still in that feed
// after reconnect or tab suspension must not look like a live delivery.
const freshness = 5000
export const flightMs = 1250
type Signal = { event: string; from: string; to: string }
type Pulse = Signal & { start: string; until: number }

function signals(p: Project, now: number) {
  const live = new Map<string, Signal>()
  const events = uniqueById(p.events).filter(
    (e) =>
      (e.kind === 'message' || e.kind === 'task') &&
      Number.isSafeInteger(e.at) &&
      e.at <= now &&
      e.at > now - freshness,
  )
  if (!events.length) return live
  const workers = new Map(
    uniqueById(p.workers)
      .filter((w) => !w.archived)
      .map((w) => [w.id, w]),
  )
  const blocked = new Set(p.issues.filter(blocksWorker).map((i) => i.worker))
  const tasks = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const messages = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  for (const e of events) {
    if (!e.ref || !e.worker || blocked.has(e.worker)) continue
    const run = workers.get(e.worker)?.run
    if (
      !run?.turn ||
      !run.key ||
      run.stop ||
      run.checking ||
      run.checkingStop ||
      run.stopIssue ||
      run.finishing
    )
      continue
    const task = run.task && tasks.get(run.task)
    if (run.task && (!task || task.worker !== e.worker || task.status !== 'working')) continue
    if (e.kind === 'message') {
      // Coordinator.received stamps the recipient event and the receipt
      // together. A retry keeps the old timestamp while connecting.
      const m = messages.get(e.ref)
      if (
        m?.from &&
        workers.has(m.from) &&
        m.to === e.worker &&
        m.attempt === run.key &&
        m.state === 'received' &&
        m.receivedAt === e.at &&
        !m.failed &&
        !m.dismissed
      )
        live.set('message:' + m.id, { event: e.id, from: m.from, to: m.to })
    } else if (e.kind === 'task' && task && task.id === e.ref && task.parent && task.delegatedByLead) {
      // Creation only queues work. Require the first confirmed child turn
      // and evidence that this parent owner actually delegated it.
      const parent = tasks.get(task.parent)
      const first = task.attempts?.[0]
      if (
        first?.id === run.key &&
        first.worker === e.worker &&
        first.turn === run.turn &&
        first.status === 'working' &&
        first.startedAt >= task.at &&
        first.startedAt <= e.at &&
        e.startedAttempt === run.key &&
        parent &&
        workers.has(parent.worker) &&
        task.delegationOrigin?.from === parent.worker &&
        !task.delegationOrigin.reassigned &&
        task.delegationOrigin.to === task.worker
      )
        live.set('delegation:' + task.id, { event: e.id, from: parent.worker, to: task.worker })
    }
  }
  return live
}

export function useTraffic(p: Project, motion: boolean, paths: Pair[]) {
  const [traffic, show] = useState(new Map<string, Pulse>())
  const seen = useRef(new Map<string, number>())
  const project = useRef<string | undefined>(undefined)
  const live = useMemo(() => signals(p, Date.now()), [p])
  useLayoutEffect(() => {
    const now = Date.now()
    const enabled =
      motion &&
      project.current === p.id &&
      !p.demo &&
      !p.activityStale &&
      !document.hidden &&
      !matchMedia('(prefers-reduced-motion: reduce)').matches
    const next = new Map<string, Pulse>()
    if (enabled && live.size)
      for (const { links } of paths) {
        // Keep one verified signal per direction, even if a turn accepts
        // several messages. The path starts at the highest-priority sender.
        const start = links[0].a
        const fresh = links.filter((link) => {
          const item = live.get(link.key)
          return item && item.from === link.a && item.to === link.b && !seen.current.has(item.event)
        })
        if (fresh.length) {
          const first = fresh[0]
          const opposite = fresh.find((link) => link.a === first.b && link.b === first.a)
          for (const link of opposite ? [first, opposite] : [first])
            next.set(link.key, { ...live.get(link.key)!, start, until: now + flightMs + 50 })
          continue
        }
        for (const link of links) {
          const pulse = traffic.get(link.key)
          if (
            pulse &&
            pulse.until > now &&
            pulse.start === start &&
            pulse.event === live.get(link.key)?.event &&
            pulse.from === link.a &&
            pulse.to === link.b
          )
            next.set(link.key, pulse)
        }
      }
    // Consume hidden, blocked and disabled events too. Keep a short history
    // across snapshot rollbacks, independent of filtering and receipt state.
    project.current = p.activityStale || p.demo ? undefined : p.id
    for (const [id, at] of seen.current) if (at <= now - freshness) seen.current.delete(id)
    for (const e of p.events) seen.current.set(e.id, now)
    if (next.size !== traffic.size || [...next].some(([key, pulse]) => traffic.get(key) !== pulse)) show(next)
  })
  useLayoutEffect(() => {
    if (!traffic.size) return
    const media = matchMedia('(prefers-reduced-motion: reduce)')
    const clear = () => show(new Map())
    const end = Math.min(...[...traffic.values()].map((pulse) => pulse.until))
    const timer = setTimeout(
      () => {
        show((active) => new Map([...active].filter(([, pulse]) => pulse.until > Date.now())))
      },
      Math.max(0, end - Date.now()),
    )
    media.addEventListener('change', clear)
    document.addEventListener('visibilitychange', clear)
    return () => {
      clearTimeout(timer)
      media.removeEventListener('change', clear)
      document.removeEventListener('visibilitychange', clear)
    }
  }, [traffic])
  return traffic
}
