import { useEffect, useState, useRef, useCallback } from 'react'
import type { Destination, Space, DeskData, DeskItem } from './types'

export function initialDestination(): Destination {
  try {
    if (window.location.hash === '#personal') return 'today'
    const saved = sessionStorage.getItem('relay:desk') ?? localStorage.getItem('relay:desk')
    if (saved?.startsWith('custom-')) return saved as Destination
    if (saved === 'coding') return 'coding'
    if (saved === 'today' || saved === 'operations' || saved === 'content') return saved
    if (window.location.hash === '#start') return 'today'
  } catch {}
  return 'coding'
}

export function rememberDesk(dest: Destination) {
  try {
    if (window.location.hash === '#personal' || window.location.hash === '#start')
      history.replaceState(history.state, '', location.pathname + location.search)
    sessionStorage.setItem('relay:desk', dest)
    localStorage.setItem('relay:desk', dest)
  } catch {}
}

export async function deskRequest(
  url: string,
  body?: unknown,
  signal?: AbortSignal,
  workspace?: string,
  project?: string,
) {
  const res = await fetch('/api/desks' + url, {
    signal,
    cache: 'no-store',
    ...(body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(workspace && { 'X-Relay-Workspace': workspace }),
            ...(project && { 'X-Relay-Project': project }),
          },
          body: JSON.stringify(body),
        }
      : {}),
  })
  const json = await res.json()
  if (!res.ok) throw new Error(json?.error || 'Could not reach Relay.')
  return json
}

export function useDeskData(revision: number | undefined) {
  const [data, setData] = useState<DeskData>()
  const [error, setError] = useState('')
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const current = ++generation.current
    try {
      const snapshot = await deskRequest('')
      if (current !== generation.current) return
      if (
        !Number.isSafeInteger(snapshot?.revision) ||
        !Array.isArray(snapshot.content) ||
        !Array.isArray(snapshot.operations)
      )
        throw new Error()
      setData(snapshot)
      setError('')
    } catch {
      if (generation.current === current)
        setError('Unable to refresh workspaces. Saved items may be out of date.')
    }
  }, [])
  useEffect(() => {
    void refresh()
    return () => {
      generation.current++
    }
  }, [revision, refresh])
  async function save(
    space: Space,
    item: DeskItem,
    requestId = crypto.randomUUID() as string,
  ): Promise<DeskItem> {
    const { updatedAt: _, ...input } = item
    try {
      const { result } = await deskRequest('', { space, item: input, requestId })
      if (result?.id !== item.id || result.revision !== item.revision + 1)
        throw new Error('Save unconfirmed. Retry to check the same request.')
      setData((prev) => {
        if (!prev || prev[space].some((row) => row.id === item.id && row.revision >= result.revision))
          return prev
        return { ...prev, [space]: [result, ...prev[space].filter((row) => row.id !== item.id)] }
      })
      return result
    } finally {
      // Retire any GET that started before this response. A retry may
      // acknowledge an older commit, so also check for later changes.
      void refresh()
    }
  }
  return { data, error, refresh, save }
}

export function useSession<T>(key: string, initial: T, valid: (raw: unknown) => boolean) {
  const [value, set] = useState<T>(() => {
    try {
      const raw = JSON.parse(sessionStorage.getItem(key) ?? 'null')
      if (valid(raw)) return raw
    } catch {}
    return initial
  })
  const [temporary, warn] = useState(false)
  function write(next: T) {
    set(next)
    try {
      if (next == null) sessionStorage.removeItem(key)
      else sessionStorage.setItem(key, JSON.stringify(next))
      warn(false)
    } catch {
      warn(true)
    }
  }
  return [value, write, temporary] as const
}
