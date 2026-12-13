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

// Opening a receipt changes the drawer, not the Activity collection.
// Reload on entry, reconnect and project changes only, never on a timer.
export function useActivityHistory(projects: Project[], enabled: boolean, notify: (text: string) => void) {
  const cache = useRef(new Map<string, History>())
  const [history, setHistory] = useState<Record<string, Log[]>>({})
  const scope = JSON.stringify([...new Set(projects.map((p) => p.id))].sort())
  useLayoutEffect(() => {
    let obsolete = false
    const ids = new Set<string>(JSON.parse(scope))
    const entries = cache.current
    const publish = () =>
      setHistory(Object.fromEntries(Array.from(entries, ([id, page]) => [id, page.events])))
    const size = entries.size
    for (const id of entries.keys()) if (!ids.has(id)) entries.delete(id)
    if (entries.size !== size) publish()
    if (!enabled) return

    async function load(id: string) {
      const previous = entries.get(id)
      const after = previous?.cursor
      const response = await request('history', id, { incremental: true, after })
      if (obsolete) return
      let page = readHistory(response, previous)
      if (!page && after) {
        const full = await request('history', id, { incremental: true })
        if (obsolete) return
        page = readHistory(full)
      }
      if (!page) throw new Error('Could not verify activity history. Reopen Activity to try again.')
      entries.set(id, page)
      if (page.events !== previous?.events) publish()
    }
    for (const id of ids)
      load(id).catch((error) => {
        if (!obsolete) notify(error.message)
      })
    return () => {
      obsolete = true
    }
  }, [scope, enabled])
  return history
}
