import { useEffectEvent, useLayoutEffect, useMemo, useRef } from 'react'
import { useLocalText } from '../localDrafts'
import type { Item } from './model'
import { decodeWatches, refreshWatch, watchLimit, type Watch } from './watch'

export type Target = Pick<Item, 'kind' | 'number'>
export type Tracking = ReturnType<typeof useWatches>

function observation(row?: Watch) {
  return JSON.stringify([row?.current ?? row?.baseline, row?.reviewed])
}

export function useWatches(project: string, repo?: string, items?: Item[], loading = false) {
  const prefix = 'relay:github-watch:v1:' + encodeURIComponent(project) + ':'
  const key = prefix + (repo?.toLowerCase() || '')
  const { text, setText, temporary } = useLocalText(key)
  const records = useMemo(() => decodeWatches(text), [text])

  function save(next: Watch[]) {
    if (!repo) return
    // A click or read can finish before another tab's storage event reaches React.
    if (!temporary) {
      try {
        if ((localStorage.getItem(key) ?? '') !== text) return
      } catch {
        // useLocalText will keep the change in this tab if storage is unavailable.
      }
    }
    setText(next.length ? JSON.stringify(next) : '')
  }

  function put(record: Watch) {
    if (records.some((row) => row.number === record.number))
      save(records.map((row) => (row.number === record.number ? record : row)))
    else if (records.length < watchLimit) save([record, ...records])
  }

  function observe(items: Item[], before?: Watch[]) {
    if (!records.length) return
    const next = records.map((row) => {
      const item = items.find((item) => item.number === row.number)
      if (!item) return row
      // Ignore a response superseded by an observation in another tab.
      if (before) {
        const old = before.find((previous) => previous.number === row.number)
        if (observation(old) !== observation(row)) return row
      }
      return refreshWatch(row, item)
    })
    if (next.some((row, i) => row !== records[i])) save(next)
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
    records,
    temporary,
    find: (target: Target) => records.find((row) => row.number === target.number && row.kind === target.kind),
    put,
    observe,
    remove: (target: Target) => save(records.filter((row) => row.number !== target.number)),
  }
}
