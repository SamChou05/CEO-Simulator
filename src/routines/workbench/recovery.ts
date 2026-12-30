import { useEffect, useRef, useState } from 'react'
import { newIntentKey } from '../../useIntentKey'
import {
  blank,
  inputsFor,
  restoreDraft,
  sameInputs,
  validDraft,
  validTitle,
  type Editor,
  type Entry,
  type StoredDraft,
  type Version,
} from './model'

type SessionDraft = StoredDraft & { recoveryId?: string; pendingRecovery?: number | null }
export type BrowserDraft = { id: string; editor: Editor; updatedAt: number }
type DraftCopy = Omit<BrowserDraft, 'id'> & { replaces?: string }
type NewCopy = { id: string; key: string; text: string }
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
      validDraft(copy.editor, 'recovery') &&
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

function validCopyTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function readSession(key: string): SessionDraft {
  try {
    const stored = JSON.parse(sessionStorage.getItem(key) ?? 'null') as SessionDraft | null
    if (
      stored &&
      validDraft(stored, 'recovery') &&
      (stored.recoveryId === undefined || typeof stored.recoveryId === 'string')
    ) {
      if (stored.pendingRecovery !== undefined && !validCopyTime(stored.pendingRecovery))
        stored.pendingRecovery = null
      return stored
    }
  } catch {}
  return blank
}

function hasText(editor: Editor) {
  return !!(editor.title || editor.output || editor.fields.length)
}

function sameEditor(a: Editor, b: Editor) {
  return (
    a.title === b.title &&
    a.output === b.output &&
    a.entryId === b.entryId &&
    a.pending?.id === b.pending?.id &&
    a.pending?.revision === b.pending?.revision &&
    a.fields.length === b.fields.length &&
    a.fields.every(({ id, label, value }, index) => {
      const field = b.fields[index]
      return id === field.id && label === field.label && value === field.value
    })
  )
}

function validStart(next: Editor) {
  return (
    validDraft(next) &&
    Array.isArray(next.fields) &&
    next.pending === undefined &&
    hasText(next) &&
    (next.entryId === undefined || (validTitle(next.title) && !!next.output.trim())) &&
    Array.from(next.fields).every((field) => !!field?.id.trim() && !!field.label.trim()) &&
    new Set(next.fields.map(({ id }) => id)).size === next.fields.length
  )
}

function recoveryKeyId(id: unknown): id is string {
  if (typeof id !== 'string') return false
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return true
  const parts = id.split('-')
  return (
    parts.length === 4 && parts.every((part) => /^(0|[1-9]\d{0,9})$/.test(part) && Number(part) <= 4294967295)
  )
}

function validRecoveryCopy(id: string, copy: DraftCopy) {
  return (
    recoveryKeyId(id) &&
    hasText(copy.editor) &&
    validCopyTime(copy.updatedAt) &&
    (copy.replaces === undefined || (copy.replaces !== id && recoveryKeyId(copy.replaces)))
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
  if (!copy || !validRecoveryCopy(identity.id, copy)) return
  return { ...identity, title: copy.editor.title, updatedAt: copy.updatedAt, replaces: copy.replaces }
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

function savedSnapshot(editor: Editor, entries: Entry[], initial: Version, versions?: Version[]) {
  const { pending } = editor
  if (!pending) return false
  const row = entries.find((entry) => entry.id === pending.id)
  if (
    !row ||
    (row.revision ?? 1) !== pending.revision ||
    row.title !== editor.title ||
    row.output !== editor.output
  )
    return false
  const version = pending.revision === 1 ? initial : versions?.find((v) => v.revision === pending.revision)
  return (
    !!version &&
    editor.fields.every((field) => version.fieldIds.includes(field.id)) &&
    new Set(editor.fields.map((field) => field.id)).size === editor.fields.length &&
    sameInputs(inputsFor(editor, version), row.inputs)
  )
}

export function useRoutineDraft(space: string, initial: Version, entries?: Entry[], versions?: Version[]) {
  const prefix = recoveryPrefix + space + ':'
  const sessionKey = 'relay:routine-draft:v1:' + space
  const [stored, setStored] = useState(() => readSession(sessionKey))
  // A save writes a pending snapshot before awaiting the server. Its receipt
  // must retire that snapshot, even if the callback captured an older render.
  const latest = useRef(stored)
  const [temporary, warn] = useState(false)
  const { recoveryId, pendingRecovery, ...content } = stored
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

  function writeSession(next: SessionDraft, durable = false) {
    try {
      sessionStorage.setItem(sessionKey, JSON.stringify(next))
      warn(false)
    } catch {
      if (durable) return false
      warn(true)
    }
    latest.current = next
    setStored(next)
    return true
  }

  useEffect(() => {
    // A lost response can leave a pending save in this tab or in recovery after
    // a restart. Reconcile only against confirmed history from the host.
    if (!entries?.length) return
    if (stored === latest.current && editor.pending && savedSnapshot(editor, entries, initial, versions)) {
      writeSession({ ...editor, entryId: editor.pending.id, pending: undefined })
    }
    let changed = false
    for (const copy of copies) {
      if (!copy.editor.pending || !validRecoveryCopy(copy.id, copy)) continue
      const key = prefix + copy.id
      const fresh = readCopy(key)
      if (fresh?.updatedAt !== copy.updatedAt || !savedSnapshot(fresh.editor, entries, initial, versions))
        continue
      try {
        // No traversal of predecessors. They may contain different work.
        localStorage.removeItem(key)
        changed = true
        announceCopy(key)
      } catch {}
    }
    if (changed) setCopies(listCopies(prefix))
  }, [entries, versions, prefix])

  function storeCopy(next: Editor, replaces?: string): NewCopy {
    // The key belongs to this immutable snapshot. Duplicated tabs can replace
    // the same predecessor without either one overwriting the other's edits.
    const id = newIntentKey()
    const key = prefix + id
    const text = JSON.stringify({ editor: next, updatedAt: Date.now(), replaces })
    if (localStorage.getItem(key) !== null) throw Error('This draft already exists.')
    localStorage.setItem(key, text)
    return { id, key, text }
  }

  function createCopy(next: Editor, replaces?: string) {
    const { id, key } = storeCopy(next, replaces)
    announceCopy(key)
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

  function failedPredecessor(available: ReturnType<typeof listCopies>) {
    const { recoveryId, pendingRecovery } = latest.current
    return available.find(
      (copy) =>
        copy.id === recoveryId && copy.updatedAt === pendingRecovery && validRecoveryCopy(copy.id, copy),
    )?.id
  }

  function failedBaseline() {
    const { recoveryId, pendingRecovery, ...previous } = latest.current
    if (pendingRecovery !== undefined) return pendingRecovery
    const prior = copies.find(
      (copy) =>
        copy.id === recoveryId &&
        validRecoveryCopy(copy.id, copy) &&
        sameEditor(copy.editor, restoreDraft(previous, initial)),
    )
    return prior?.updatedAt ?? null
  }

  function write(next: Editor, keepCopy: boolean) {
    const { recoveryId, pendingRecovery } = latest.current
    const predecessor = pendingRecovery === undefined ? recoveryId : failedPredecessor(listCopies(prefix))
    const needsCopy = keepCopy && hasText(next)
    let nextId = recoveryId
    let wroteCopy = false
    try {
      nextId = needsCopy ? createCopy(next, predecessor) : undefined
      wroteCopy = needsCopy
      writeSession({ ...next, recoveryId: nextId })
      if (predecessor && predecessor !== nextId) removeCopy(predecessor)
      setBackupError(false)
    } catch {
      // The session has newer text than its last backup. Remember which
      // snapshot it may replace once local storage starts working again.
      writeSession({
        ...next,
        recoveryId: nextId,
        pendingRecovery: needsCopy && !wroteCopy ? failedBaseline() : undefined,
      })
      setBackupError(true)
    }
    setCopies(listCopies(prefix))
  }

  function ensureCopy() {
    if (
      backupError ||
      ensured.current === stored ||
      (pendingRecovery === undefined && copies.some((copy) => copy.id === recoveryId))
    )
      return
    ensured.current = stored
    if (pendingRecovery !== undefined && recoveryId) {
      const recovered = listCopies(prefix).find(
        (copy) =>
          copy.replaces === recoveryId && validRecoveryCopy(copy.id, copy) && sameEditor(copy.editor, editor),
      )
      if (recovered) {
        writeSession({ ...editor, recoveryId: recovered.id })
        return
      }
    }
    write(editor, true)
  }

  function startDraft(next: Editor, keepCurrent: boolean) {
    if (!validStart(next)) return false
    const staged: NewCopy[] = []
    try {
      if (keepCurrent && hasText(editor)) {
        if (!validDraft(editor, 'recovery')) return false
        const available = listCopies(prefix)
        const alreadySaved = available.some(
          (copy) => validRecoveryCopy(copy.id, copy) && sameEditor(copy.editor, editor),
        )
        if (!alreadySaved) staged.push(storeCopy(editor, failedPredecessor(available)))
      }
      const draft: SessionDraft = {
        title: next.title,
        output: next.output,
        fields: next.fields.map(({ id, label, value }) => ({ id, label, value })),
        ...(next.entryId !== undefined && { entryId: next.entryId }),
      }
      if (draft.entryId === undefined) {
        const copy = storeCopy(draft)
        staged.push(copy)
        draft.recoveryId = copy.id
      }
      if (!writeSession(draft, true)) throw Error('Could not open this draft.')
    } catch {
      // Roll back only the new immutable copies. Existing predecessors and
      // copies changed by another window belong to their original drafts.
      for (const { key, text } of staged.reverse()) {
        try {
          if (localStorage.getItem(key) === text) localStorage.removeItem(key)
        } catch {
          announceCopy(key)
        }
      }
      setCopies(listCopies(prefix))
      return false
    }
    for (const { key } of staged) announceCopy(key)
    setCopies(listCopies(prefix))
    setBackupError(false)
    return true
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
    startDraft,
    resume,
    discard,
  }
}
