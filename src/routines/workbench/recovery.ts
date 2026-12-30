import { useEffect, useRef, useState } from 'react'
import { useSession } from '../../desks/data'
import { newIntentKey } from '../../useIntentKey'
import { blank, restoreDraft, validDraft, type Editor, type StoredDraft, type Version } from './model'

type SessionDraft = StoredDraft & { recoveryId?: string }
export type BrowserDraft = { id: string; editor: Editor; updatedAt: number }
type DraftCopy = Omit<BrowserDraft, 'id'> & { replaces?: string }
export type RoutineDraftMetadata = {
  space: string
  id: string
  title: string
  updatedAt: number
  replaces?: string
}

const recoveryPrefix = 'relay:routine-recovery:v1:'
export const routineDraftChanged = 'relay:routine-draft-changed'

function decodeCopy(raw: string | null) {
  try {
    const copy = JSON.parse(raw ?? 'null') as DraftCopy | null
    if (
      copy &&
      validDraft(copy.editor) &&
      Array.isArray(copy.editor.fields) &&
      Number.isFinite(copy.updatedAt) &&
      Math.abs(copy.updatedAt) <= 8.64e15
    )
      return copy
  } catch {}
}

function readCopy(key: string) {
  try {
    return decodeCopy(localStorage.getItem(key))
  } catch {}
}

function listCopies(prefix: string) {
  const copies: (DraftCopy & { id: string })[] = []
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(prefix)) continue
      const copy = readCopy(key)
      if (copy) copies.push({ id: key.slice(prefix.length), ...copy })
    }
  } catch {}
  const replaced = new Set(copies.map((copy) => copy.replaces))
  return copies.filter((copy) => !replaced.has(copy.id)).sort((a, b) => b.updatedAt - a.updatedAt)
}

function validSession(value: unknown) {
  const stored = value as SessionDraft | null
  return validDraft(stored) && (stored?.recoveryId === undefined || typeof stored.recoveryId === 'string')
}

function hasText(editor: Editor) {
  return !!(editor.title || editor.output || editor.fields.length)
}

function recoveryKeyId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return true
  const parts = id.split('-')
  return (
    parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,9})$/.test(part) && Number(part) <= 4294967295)
  )
}

export function routineDraftKey(key: string) {
  if (!key.startsWith(recoveryPrefix)) return
  const scope = key.slice(recoveryPrefix.length)
  const separator = scope.indexOf(':')
  if (separator < 1) return
  const id = scope.slice(separator + 1)
  if (recoveryKeyId(id)) return { space: scope.slice(0, separator), id }
}

export function readRoutineDraftMetadata(key: string): RoutineDraftMetadata | undefined {
  const identity = routineDraftKey(key)
  if (!identity) return
  const copy = decodeCopy(localStorage.getItem(key))
  if (!copy || !hasText(copy.editor) || !Number.isSafeInteger(copy.updatedAt) || copy.updatedAt <= 0) return
  const { replaces } = copy
  if (replaces !== undefined && (!recoveryKeyId(replaces) || replaces === identity.id)) return
  return { ...identity, title: copy.editor.title, updatedAt: copy.updatedAt, replaces }
}

export function listRoutineDraftMetadata(spaces: ReadonlySet<string>) {
  const rows = new Map<string, RoutineDraftMetadata>()
  if (!spaces.size) return rows
  for (let index = 0; index < localStorage.length; index++) {
    const key = localStorage.key(index)
    if (!key) continue
    const identity = routineDraftKey(key)
    if (!identity || !spaces.has(identity.space)) continue
    const row = readRoutineDraftMetadata(key)
    if (row) rows.set(key, row)
  }
  return rows
}

function announceCopy(key: string) {
  window.dispatchEvent(new CustomEvent(routineDraftChanged, { detail: key }))
}

export function useRoutineDraft(space: string, initial: Version) {
  const prefix = recoveryPrefix + space + ':'
  const [stored, writeSession, temporary] = useSession<SessionDraft>(
    'relay:routine-draft:v1:' + space,
    blank,
    validSession,
  )
  const { recoveryId, ...content } = stored
  const editor = restoreDraft(content, initial)
  const [copies, setCopies] = useState(() => listCopies(prefix))
  const [backupError, setBackupError] = useState(false)
  const ensured = useRef<SessionDraft | null>(null)

  useEffect(() => {
    const refresh = () => setCopies(listCopies(prefix))
    const changed = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(prefix)) refresh()
    }
    window.addEventListener('storage', changed)
    window.addEventListener('pageshow', refresh)
    refresh()
    return () => {
      window.removeEventListener('storage', changed)
      window.removeEventListener('pageshow', refresh)
    }
  }, [prefix])

  function createCopy(next: Editor, replaces?: string) {
    // The key belongs to this immutable snapshot. Duplicated tabs can replace
    // the same predecessor without either one overwriting the other's edits.
    const id = newIntentKey()
    localStorage.setItem(prefix + id, JSON.stringify({ editor: next, updatedAt: Date.now(), replaces }))
    announceCopy(prefix + id)
    return id
  }

  function removeCopy(id: string) {
    let key = prefix + id
    while (true) {
      const replaced = readCopy(key)?.replaces
      localStorage.removeItem(key)
      announceCopy(key)
      if (!replaced) return
      key = prefix + replaced
    }
  }

  function write(next: Editor, keepCopy: boolean) {
    let nextId = recoveryId
    try {
      nextId = keepCopy && hasText(next) ? createCopy(next, recoveryId) : undefined
      writeSession({ ...next, recoveryId: nextId })
      if (recoveryId && recoveryId !== nextId) removeCopy(recoveryId)
      setBackupError(false)
    } catch {
      writeSession({ ...next, recoveryId: nextId })
      setBackupError(true)
    }
    setCopies(listCopies(prefix))
  }

  function ensureCopy() {
    if (backupError || ensured.current === stored || copies.some((copy) => copy.id === recoveryId)) return
    ensured.current = stored
    write(editor, true)
  }

  function resume(id: string, keepCurrent: boolean) {
    const available = listCopies(prefix)
    const copy = available.find((snapshot) => snapshot.id === id)
    if (!copy) {
      setCopies(available)
      return 'missing'
    }
    if (keepCurrent && hasText(editor)) {
      const prior = recoveryId ? readCopy(prefix + recoveryId) : undefined
      if (!prior || JSON.stringify(prior.editor) !== JSON.stringify(editor)) {
        try {
          createCopy(editor)
          if (recoveryId) removeCopy(recoveryId)
          setCopies(listCopies(prefix))
        } catch {
          setCopies(listCopies(prefix))
          return 'unavailable'
        }
      }
    }
    writeSession({ ...copy.editor, recoveryId: id })
    setBackupError(false)
    return 'resumed'
  }

  function discard(id: string) {
    try {
      removeCopy(id)
      setCopies(listCopies(prefix))
      return true
    } catch {
      return false
    }
  }

  return {
    editor,
    recoveryId,
    copies: copies.filter((copy) => copy.id !== recoveryId),
    temporary,
    backupError,
    ensureCopy,
    write,
    resume,
    discard,
  }
}
