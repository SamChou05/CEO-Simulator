import { useEffect, useRef, useState } from 'react'
import { useSession } from '../../desks/data'
import { newIntentKey } from '../../useIntentKey'
import { blank, restoreDraft, validDraft, type Editor, type StoredDraft, type Version } from './model'

type SessionDraft = StoredDraft & { recoveryId?: string }
export type BrowserDraft = { id: string; editor: Editor; updatedAt: number }
type DraftCopy = Omit<BrowserDraft, 'id'> & { replaces?: string }

function readCopy(key: string) {
  try {
    const copy = JSON.parse(localStorage.getItem(key) ?? 'null') as DraftCopy | null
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

export function useRoutineDraft(space: string, initial: Version) {
  const prefix = 'relay:routine-recovery:v1:' + space + ':'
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
    return id
  }

  function removeCopy(id: string) {
    let key = prefix + id
    while (true) {
      const replaced = readCopy(key)?.replaces
      localStorage.removeItem(key)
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
    copies: copies.filter((copy) => copy.id !== recoveryId),
    temporary,
    backupError,
    ensureCopy,
    write,
    resume,
    discard,
  }
}
