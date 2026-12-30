import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readLocalText, useLocalText } from '../localDrafts'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from './protocol'

export type FrontendTurn = { request: string; change: string }
type Version = { app: Frontend; stamp: number; conversation?: FrontendTurn[] }
type Library = { id: string; enabled: boolean; versions: Version[] }
type Preview = {
  key: string
  storage: string
  app: Frontend
  original: string
  conversation: FrontendTurn[]
}
const conversationLimit = 4

function readConversation(value: unknown): FrontendTurn[] | undefined {
  if (
    Array.isArray(value) &&
    value.length <= conversationLimit &&
    value.every(
      (turn) =>
        typeof turn?.request === 'string' &&
        turn.request.length <= 2400 &&
        typeof turn.change === 'string' &&
        turn.change.length <= 420,
    )
  )
    return value
}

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
    return {
      ...saved,
      versions: saved.versions.map(({ app, stamp, conversation }: Version) => ({
        app,
        stamp,
        conversation: readConversation(conversation),
      })),
    }
  } catch {
    return
  }
}

function compareStores(current?: Frontend, next?: Frontend) {
  const disconnected: string[] = []
  const changed: string[] = []
  for (const api of current?.apis ?? []) {
    if (!api.resources.includes('store')) continue
    const replacement = next?.apis.find(
      (candidate) => candidate.id === api.id && candidate.resources.includes('store'),
    )
    if (!replacement) disconnected.push(api.id)
    else if (
      api.source !== replacement.source ||
      JSON.stringify(api.inputs) !== JSON.stringify(replacement.inputs)
    )
      changed.push(api.id)
  }
  return { disconnected, changed, needsConsent: !!(disconnected.length || changed.length) }
}

export function useFrontend(space?: string) {
  const storage = 'relay:frontend:1:' + (space ?? 'coding')
  const stored = useLocalText(storage)
  const saved = useMemo(() => read(stored.text, space), [stored.text, space])
  const [proposal, setProposal] = useState<Preview>()
  const latest = useRef<Preview | undefined>(undefined)
  const scope = useRef<string | undefined>(storage)
  useLayoutEffect(() => {
    scope.current = storage
    return () => {
      scope.current = undefined
    }
  }, [storage])
  const preview = proposal?.storage === storage ? proposal : undefined
  const [error, warn] = useState('')
  const stale = !!preview && preview.original !== stored.text
  const current = saved?.versions[0].app
  const conversation = preview?.conversation ?? saved?.versions[0].conversation ?? []
  const storageChanges = compareStores(preview ? current : undefined, preview?.app)
  const conflict = 'This workspace changed. Discard any stale preview and try again.'
  const latestPreview = () => (latest.current?.storage === storage ? latest.current : undefined)
  function checkBaseline() {
    if (
      scope.current !== storage ||
      latestPreview() !== preview ||
      stale ||
      readLocalText(storage) !== stored.text
    )
      throw Error(conflict)
  }
  function stage(next?: Preview) {
    latest.current = next
    setProposal(next)
    warn('')
  }
  function update(next: Library) {
    try {
      checkBaseline()
      stored.updateText((raw) => {
        if (raw !== stored.text) throw Error(conflict)
        return JSON.stringify(next)
      })
      stage(undefined)
      return true
    } catch (e) {
      warn((e as Error).message)
      return false
    }
  }
  function keep(confirmed?: Preview) {
    if (!preview || (storageChanges.needsConsent && confirmed !== preview)) return false
    return update({
      id: saved?.id ?? 'frontend-' + crypto.randomUUID(),
      enabled: true,
      versions: [
        { app: preview.app, stamp: Date.now(), conversation: preview.conversation },
        ...(saved?.versions ?? []),
      ].slice(0, 6),
    })
  }
  return {
    current,
    preview,
    stale,
    keep,
    error,
    conversation,
    storageChanges,
    id: saved?.id,
    raw: stored.text,
    versions: saved?.versions ?? [],
    temporary: stored.temporary,
    invalid: !!stored.text && !saved,
    active: preview?.app ?? (saved?.enabled ? current : undefined),
    propose(app: Frontend, turns = conversation) {
      if (!validFrontend(app, space)) throw Error('Invalid workspace definition or unavailable API.')
      checkBaseline()
      stage({
        key: crypto.randomUUID(),
        storage,
        app,
        original: stored.text,
        conversation: turns.slice(-conversationLimit),
      })
    },
    discard() {
      if (scope.current === storage && latestPreview() === preview) stage(undefined)
    },
    enabled: !!saved?.enabled,
    toggle() {
      if (saved) update({ ...saved, enabled: !saved.enabled })
    },
  }
}
