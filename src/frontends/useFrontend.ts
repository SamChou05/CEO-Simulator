import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { readLocalText, useLocalText } from '../localDrafts'
import { validFrontend } from '../../server/frontend-spec.mjs'
import type { Frontend } from './protocol'
import { editablePreview, useDesignDraft, type DesignDraft, type DraftCode } from './designDraft'

export type FrontendTurn = { request: string; change: string }
type Version = { app: Frontend; stamp: number; key?: string; conversation?: FrontendTurn[] }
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
      versions: saved.versions.map(({ app, stamp, key, conversation }: Version) => ({
        app,
        stamp,
        key: typeof key === 'string' ? key : undefined,
        conversation: readConversation(conversation),
      })),
    }
  } catch {
    return
  }
}

// Keep the draft small while distinguishing different installed versions, including
// versions from older Relay releases that only have a timestamp.
function designBase(saved?: Library) {
  return saved ? JSON.stringify([saved.id, saved.versions[0].stamp, saved.versions[0].key]) : ''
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

export function useFrontend(space?: string, projectId?: string) {
  // Installed Coding designs are shared. Unfinished work belongs to one project.
  const libraryKey = 'relay:frontend:1:' + (space ?? 'coding')
  const storage = space ?? (projectId ? 'coding:' + projectId : 'coding')
  const stored = useLocalText(libraryKey)
  const saved = useMemo(() => read(stored.text, space), [stored.text, space])
  const design = useDesignDraft(storage)
  const [proposal, setProposal] = useState<Preview>()
  const latest = useRef<Preview | undefined>(undefined)
  const scope = useRef<string | undefined>(storage)
  useLayoutEffect(() => {
    scope.current = storage
    if (latest.current?.storage !== storage) latest.current = undefined
    return () => {
      scope.current = undefined
    }
  }, [storage])
  if (proposal && proposal.storage !== storage) setProposal(undefined)
  const preview = proposal?.storage === storage ? proposal : undefined
  const [error, warn] = useState('')
  const stale = !!preview && preview.original !== stored.text
  const current = saved?.versions[0].app
  const storageChanges = compareStores(preview ? current : undefined, preview?.app)
  const invalid = !!stored.text && !saved
  const base = invalid ? 'unavailable' : designBase(saved)
  const draftStale = !!design.draft && design.draft.base !== base
  const reviewCode = !preview && design.draft?.reviewCode
  const recovery =
    design.paused || (!preview && (draftStale || (design.draft?.preview && !reviewCode)))
      ? design.draft
      : undefined
  const draftCode = recovery ? undefined : design.draft?.code
  // The installed Coding frontend can come from another project. Keep its
  // metadata and history out of any code recovered from this project's draft.
  const original = reviewCode ? design.draft?.preview : undefined
  const checkedCode = editablePreview(original?.app)
  const conversation = reviewCode
    ? (readConversation(original?.conversation) ?? [])
    : (preview?.conversation ?? saved?.versions[0].conversation ?? [])
  const conflict = 'This workspace changed. Discard any stale preview and try again.'
  const latestPreview = () => (latest.current?.storage === storage ? latest.current : undefined)
  function checkBaseline() {
    if (
      scope.current !== storage ||
      latestPreview() !== preview ||
      stale ||
      readLocalText(libraryKey) !== stored.text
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
      stored.updateDurably((raw) => {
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
    const next = {
      id: saved?.id ?? 'frontend-' + crypto.randomUUID(),
      enabled: true,
      versions: [
        { app: preview.app, stamp: Date.now(), key: preview.key, conversation: preview.conversation },
        ...(saved?.versions ?? []),
      ].slice(0, 6),
    }
    if (!update(next)) return false
    if (draftCode?.pending) design.write({ base: designBase(next), code: draftCode }, true)
    else design.write()
    return true
  }
  return {
    draftScope: storage,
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
    invalid,
    active: preview?.app ?? (saved?.enabled ? current : undefined),
    designDraft: {
      enabled: !!design.key,
      recovery,
      invalid: design.invalid,
      stale: draftStale,
      code: draftCode,
      reviewCode,
      checkedApp: original && validFrontend(original.app, space) ? (original.app as Frontend) : undefined,
      canRevert:
        !reviewCode ||
        (!!checkedCode &&
          (checkedCode.source !== draftCode?.source || checkedCode.definitions !== draftCode?.definitions)),
      edit(code: DraftCode) {
        if (recovery || design.invalid) return
        design.write({ ...design.draft, base: design.draft?.base ?? base, code })
      },
      revert() {
        if (!draftCode) return
        if (reviewCode && design.draft) {
          if (checkedCode) design.write({ ...design.draft, code: checkedCode })
        } else if (design.draft?.preview) design.write({ ...design.draft, code: undefined })
        else design.write()
      },
      recoverCode(draft: DesignDraft, code: DraftCode) {
        checkBaseline()
        if (preview || draft !== recovery) throw Error(conflict)
        design.write({ base, code, preview: draft.preview, reviewCode: true })
      },
      discard() {
        if (!preview && (recovery || reviewCode || design.invalid)) design.write()
      },
    },
    propose(app: Frontend, turns = conversation, options?: { code?: DraftCode; recovery?: DesignDraft }) {
      if (!validFrontend(app, space)) throw Error('Invalid workspace definition or unavailable API.')
      checkBaseline()
      if (options?.recovery && (options.recovery !== recovery || draftStale)) throw Error(conflict)
      if (design.invalid || (recovery && !options?.recovery))
        throw Error('Resume or discard the unfinished design in the Full workspace editor first.')
      if (draftCode?.pending && !options?.code)
        throw Error('Preview or revert the unfinished code edits in the Full workspace editor first.')
      const next = {
        key: crypto.randomUUID(),
        storage,
        app,
        original: stored.text,
        conversation:
          readConversation(options?.recovery?.preview?.conversation) ?? turns.slice(-conversationLimit),
      }
      stage(next)
      return design.write({
        base,
        preview: { app, conversation: next.conversation },
        code: options?.recovery?.code ?? options?.code,
      })
    },
    discard() {
      if (scope.current !== storage || latestPreview() !== preview) return
      stage(undefined)
      if (preview) {
        if (draftCode?.pending) design.write({ base: design.draft?.base ?? base, code: draftCode }, true)
        else design.write()
      }
    },
    enabled: !!saved?.enabled,
    toggle() {
      if (saved) update({ ...saved, enabled: !saved.enabled })
    },
  }
}
