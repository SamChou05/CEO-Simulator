import { useMemo, useState } from 'react'
import { useLocalText } from '../localDrafts'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from './protocol'

type Version = { app: Frontend; stamp: number }
type Library = { id: string; enabled: boolean; versions: Version[] }
function read(raw: string, space?: string): Library | undefined {
  if (!raw) return
  try {
    const saved = JSON.parse(raw)
    if (
      typeof saved.id !== 'string' ||
      !/^frontend-[\da-f-]{36}$/.test(saved.id) ||
      typeof saved.enabled !== 'boolean' ||
      !Array.isArray(saved.versions) ||
      !saved.versions.length ||
      saved.versions.length > 6 ||
      !saved.versions.every((v: Version) => Number.isSafeInteger(v?.stamp) && validFrontend(v.app, space))
    )
      return
    return saved
  } catch {
    return
  }
}

export function useFrontend(space?: string) {
  const stored = useLocalText('relay:frontend:1:' + (space ?? 'coding'))
  const saved = useMemo(() => read(stored.text, space), [stored.text, space])
  const [preview, stage] = useState<{ app: Frontend; original: string }>()
  const [error, warn] = useState('')
  const stale = !!preview && preview.original !== stored.text
  const current = saved?.versions[0].app
  function update(next: Library) {
    try {
      stored.updateText((raw) => {
        if (raw !== stored.text || stale)
          throw Error('This workspace changed in another window. Discard the preview and try again.')
        return JSON.stringify(next)
      })
      stage(undefined)
      warn('')
      return true
    } catch (e) {
      warn((e as Error).message)
      return false
    }
  }
  function keep() {
    if (!preview) return
    return update({
      id: saved?.id ?? 'frontend-' + crypto.randomUUID(),
      enabled: true,
      versions: [{ app: preview.app, stamp: Date.now() }, ...(saved?.versions ?? [])].slice(0, 6),
    })
  }
  return {
    current,
    preview,
    stale,
    keep,
    error,
    id: saved?.id,
    raw: stored.text,
    versions: saved?.versions ?? [],
    temporary: stored.temporary,
    invalid: !!stored.text && !saved,
    active: preview?.app ?? (saved?.enabled ? current : undefined),
    propose(app: Frontend) {
      if (!validFrontend(app, space)) throw Error('Invalid workspace definition or unavailable API.')
      stage({ app, original: stored.text })
      warn('')
    },
    discard() {
      stage(undefined)
      warn('')
    },
    enabled: !!saved?.enabled,
    toggle() {
      if (saved) update({ ...saved, enabled: !saved.enabled })
    },
  }
}
