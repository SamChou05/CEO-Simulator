import { useLayoutEffect, useRef, useState } from 'react'
import { request } from '../request'
import type { Log, Project } from '../types'

type History = { events: Log[]; cursor?: string }

function readHistory(value: unknown, previous?: History): History | undefined {
  const legacy = Array.isArray(value)
  const page = legacy ? { events: value } : value
  if (!page || typeof page !== 'object' || !('events' in page)) return
  const { events } = page
  if (!Array.isArray(events)) return
  if (legacy) return { events }
  if (!('cursor' in page)) return
  const { cursor } = page
  if (typeof cursor !== 'string' || !cursor.trim() || cursor.length > 256) return
  if (!('base' in page)) return { events, cursor }
  if (!previous?.cursor || page.base !== previous.cursor || (events.length && cursor === page.base)) return
  // Retain duplicate IDs for receipt validation. Activity applies its own
  // live-snapshot precedence and filtering after the complete history loads.
  return { events: events.length ? events.concat(previous.events) : previous.events, cursor }
}

type WindowRead = { head: Log[]; size: number; pending: boolean }

// Coordinator retains 200 events. Track two consecutive rows since a single
// ID and timestamp can repeat. Only the cursor authorizes a history merge.
const windowSize = 200
function overlaps(events: Log[], head: Log[]) {
  return (
    head.length > 0 &&
    events.some((_, i) =>
      head.every((row, offset) => {
        const next = events[i + offset]
        return next?.id === row?.id && next?.at === row?.at
      }),
    )
  )
}

export function useActivityHistory(projects: Project[], enabled: boolean, notify: (text: string) => void) {
  const cache = useRef(new Map<string, History>())
  const windows = useRef(new Map<string, WindowRead>())
  const [history, setHistory] = useState<Record<string, Log[]>>({})
  const scope = JSON.stringify([...new Set(projects.map((p) => p.id))].sort())
  const publish = () =>
    setHistory(Object.fromEntries(Array.from(cache.current, ([id, page]) => [id, page.events])))

  // Entry, reconnect and project changes start a new generation. Changing
  // filters or opening another project's receipt leaves every read alone.
  useLayoutEffect(() => {
    const ids = new Set<string>(JSON.parse(scope))
    const entries = cache.current
    const size = entries.size
    for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id)
    if (entries.size !== size) publish()
    return () => windows.current.clear()
  }, [scope, enabled])

  useLayoutEffect(() => {
    if (!enabled) return
    const active = windows.current
    for (const { id, events, storageHold, demo } of projects) {
      if (storageHold) {
        active.delete(id)
        continue
      }
      const last = active.get(id)
      // A reset may shrink the window or replace the entire demo in place.
      const replaced = demo && last?.head.length && events.length < windowSize && !overlaps(events, last.head)
      if (last && (events.length < last.size || replaced)) {
        if (cache.current.delete(id)) publish()
      } else if (last) {
        last.size = events.length
        if (
          last.pending ||
          events.length < windowSize ||
          !cache.current.get(id)?.cursor ||
          overlaps(events, last.head)
        )
          continue
      }
      const read = { head: events.slice(0, 2), size: events.length, pending: true }
      active.set(id, read)
      const current = () => active.get(id) === read
      async function load() {
        const prior = cache.current.get(id)
        const after = prior?.cursor
        const response = await request('history', id, { incremental: true, after })
        if (!current()) return
        let page = readHistory(response, prior)
        if (!page && after) {
          const full = await request('history', id, { incremental: true })
          if (!current()) return
          page = readHistory(full)
        }
        if (!page) throw new Error('Could not verify activity history. Reopen Activity to try again.')
        cache.current.set(id, page)
        read.pending = false
        // Re-evaluate the latest window even if no rows arrived. Several
        // snapshots can pass during a read, but only one read runs per project.
        publish()
      }
      load().catch((error) => {
        if (!current()) return
        read.pending = false
        notify(error.message)
      })
    }
  })
  return history
}
