import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { noteOrigin, useWatchStore } from './watchStore'
import type { Item } from './model'
import { decodeWatches, observeWatch, watchLimit, type Watch } from './watch'

export type Target = Pick<Item, 'kind' | 'number'>
export type Tracking = ReturnType<typeof useWatches>

export function useWatches(project: string, repo?: string, items?: Item[], loading = false) {
  const store = useWatchStore(project, repo)
  const { prefix, key, records, synchronized, save } = store

  // A batch must respect even an acknowledgement or owner change that leaves
  // the latest GitHub signals identical. Never restore an entry that vanished.
  function unchanged(expected: Watch) {
    const row = records.find((row) => row.number === expected.number)
    return JSON.stringify(row) === JSON.stringify(expected) && synchronized()
  }

  function put(record: Watch) {
    if (records.some((row) => row.number === record.number))
      save(records.map((row) => (row.number === record.number ? record : row)))
    else if (records.length < watchLimit) save([record, ...records])
  }

  function observe(items: Item[], before?: Watch[]) {
    if (repo) noteOrigin(project, repo)
    if (!records.length) return
    const observedAt = Date.now()
    const next = records.map((row) => {
      const item = items.find((item) => item.number === row.number)
      if (!item) return row
      // Ignore a response superseded by an observation in another tab.
      if (before) {
        const old = before.find((previous) => previous.number === row.number)
        if (JSON.stringify(old) !== JSON.stringify(row)) return row
      }
      return observeWatch(row, item, observedAt)
    })
    return next.every((row, i) => row === records[i]) || save(next)
  }

  // Compare only fresh results. An acknowledgement or an updated detail must
  // never cause the older, still mounted list to replay its previous snapshot.
  const compare = useEffectEvent(observe)
  const outstanding = useRef(new Map<string, Watch[]>())
  useLayoutEffect(() => {
    if (!loading) {
      if (items) compare(items, outstanding.current.get(key))
      outstanding.current.clear()
      return
    }
    // The origin is unknown until the list arrives. Retain the pre-write
    // metadata only for this project's watch keys touched during the read.
    function remember(event: StorageEvent) {
      if (event.key?.startsWith(prefix) && !outstanding.current.has(event.key))
        outstanding.current.set(event.key, decodeWatches(event.oldValue))
    }
    window.addEventListener('storage', remember)
    return () => window.removeEventListener('storage', remember)
  }, [items, key, prefix, loading])

  return {
    ...store,
    originUnavailable: () => noteOrigin(project, null),
    find: (target: Target) => records.find((row) => row.number === target.number && row.kind === target.kind),
    put,
    observe,
    unchanged,
    remove: (target: Target) => save(records.filter((row) => row.number !== target.number)),
  }
}
