export type Reply = {
  text: string
  kind: 'answer' | 'routine' | 'app' | 'coding'
  name: string
  fields: string[]
  instructions: string
}
export type ChatSource = {
  text: string
  scope: 'draft' | 'selection'
  origin?: number | 'file'
  offset?: number
}
export type Exchange = { prompt: string; reply: Reply; source?: ChatSource }
export type DraftVersion = { text: string; updated: number; reason: 'revision' | 'restore' | 'manual' }
// A local review is part of the working copy, never a chat turn or a queued
// request. Any subsequent change to the document invalidates its position.
export type RevisionDraft = {
  prompt: string
  source: string
  selected: boolean
  start: number | null
  suggestion?: string
}
type DraftContent = { text: string; versions?: DraftVersion[]; edited?: number; review?: RevisionDraft }
type ChatDocument = { turn: number } & DraftContent
type ChatFile = { name: string; original: string } & DraftContent
export type Chat = {
  id: string
  updated: number
  draft: string
  messageUpdated?: number
  turns: Exchange[]
  documents?: ChatDocument[]
  file?: ChatFile
  source?: ChatSource
}

const storeName = 'chats'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function dataProperty(value: object, key: PropertyKey) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return !!descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
}

function record(value: unknown, keys: string[], optional: string[] = []): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return false
  const count = keys.length + optional.filter((key) => dataProperty(value, key)).length
  return Reflect.ownKeys(value).length === count && keys.every((key) => dataProperty(value, key))
}

function list(value: unknown): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false
  for (let i = 0; i < value.length; i++) if (!dataProperty(value, i)) return false
  return true
}

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max && !/[\0\ud800-\udfff]/u.test(value)
}

function nonblank(value: unknown, max: number): value is string {
  return text(value, max) && !!value.trim()
}

function label(value: unknown, max: number): value is string {
  return nonblank(value, max) && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

function readReply(value: unknown): Reply | undefined {
  if (!record(value, ['text', 'kind', 'name', 'fields', 'instructions'])) return
  const { text: reply, kind, name, fields, instructions } = value
  if (!nonblank(reply, 8000) || typeof name !== 'string' || typeof instructions !== 'string' || !list(fields))
    return

  const labels: string[] = []
  if (kind === 'routine') {
    if (!label(name, 48) || !nonblank(instructions, 2000) || !fields.length || fields.length > 6) return
    for (const field of fields) {
      if (!label(field, 60)) return
      labels.push(field)
    }
    if (new Set(labels.map((field) => field.trim().toLowerCase())).size !== labels.length) return
  } else {
    if (fields.length) return
    if (kind === 'app') {
      if (!label(name, 48) || !nonblank(instructions, 2400)) return
    } else if ((kind !== 'answer' && kind !== 'coding') || name !== '' || instructions !== '') return
  }
  return { text: reply, kind, name, fields: labels, instructions }
}

function draftText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 100000
}

function editTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15
}

function readVersions(value: unknown): DraftVersion[] | undefined {
  if (!list(value) || value.length > 10) return
  const versions: DraftVersion[] = []
  let previousUpdated = Number.MAX_SAFE_INTEGER
  for (const version of value) {
    if (!record(version, ['text', 'updated', 'reason'])) return
    const { text, updated, reason } = version
    if (
      !draftText(text) ||
      typeof updated !== 'number' ||
      !Number.isSafeInteger(updated) ||
      updated < 0 ||
      updated > previousUpdated ||
      (reason !== 'revision' && reason !== 'restore' && reason !== 'manual')
    )
      return
    versions.push({ text, updated, reason })
    previousUpdated = updated
  }
  return versions
}

function readReview(value: unknown, draft: string): RevisionDraft | undefined {
  if (!record(value, ['prompt', 'source', 'selected', 'start'], ['suggestion'])) return
  const { prompt, source, selected, start, suggestion } = value
  if (
    !draftText(prompt) ||
    !prompt.length ||
    !nonblank(source, 24000) ||
    typeof selected !== 'boolean' ||
    (start !== null &&
      (typeof start !== 'number' ||
        !Number.isSafeInteger(start) ||
        start < 0 ||
        draft.slice(start, start + source.length) !== source ||
        (!selected && source !== draft)))
  )
    return
  const review: RevisionDraft = { prompt, source, selected, start }
  if (suggestion !== undefined) {
    if (
      !nonblank(suggestion, 32000) ||
      suggestion === source ||
      (start !== null && draft.length - source.length + suggestion.length > 100000)
    )
      return
    review.suggestion = suggestion
  }
  return review
}

function readDraft(value: Record<string, unknown>): DraftContent | undefined {
  const { text } = value
  const edited = Object.hasOwn(value, 'edited') ? value.edited : undefined
  if (!draftText(text) || (edited !== undefined && !editTimestamp(edited))) return
  const draft: DraftContent = { text }
  if (Object.hasOwn(value, 'versions') && value.versions !== undefined) {
    const versions = readVersions(value.versions)
    if (!versions) return
    draft.versions = versions
  }
  if (edited !== undefined) draft.edited = edited
  if (Object.hasOwn(value, 'review') && value.review !== undefined) {
    const review = readReview(value.review, text)
    if (!review) return
    draft.review = review
  }
  return draft
}

function readDocuments(value: unknown, turnCount: number): ChatDocument[] | undefined {
  if (!list(value) || value.length > turnCount) return
  const documents: ChatDocument[] = []
  const seen = new Set<number>()
  for (const document of value) {
    if (!record(document, ['turn', 'text'], ['versions', 'edited', 'review'])) return
    const { turn } = document
    if (
      typeof turn !== 'number' ||
      !Number.isInteger(turn) ||
      turn < 0 ||
      turn >= turnCount ||
      seen.has(turn)
    )
      return
    const draft = readDraft(document)
    if (!draft) return
    seen.add(turn)
    documents.push({ turn, ...draft })
  }
  return documents
}

function readFile(value: unknown): ChatFile | undefined {
  if (!record(value, ['name', 'original', 'text'], ['versions', 'edited', 'review'])) return
  const { name, original } = value
  if (
    !label(name, 255) ||
    /[\\/:\u2028\u2029]/u.test(name) ||
    !draftText(original) ||
    /[\ud800-\udfff]/u.test(original)
  )
    return
  const draft = readDraft(value)
  if (draft) return { name, original, ...draft }
}

function readSource(value: unknown, turns: number, hasFile: boolean): ChatSource | undefined {
  if (!record(value, ['text', 'scope'], ['origin', 'offset'])) return
  const { text, scope, origin, offset } = value
  if (
    (scope !== 'draft' && scope !== 'selection') ||
    !nonblank(text, 100000) ||
    /[\x00-\x08\x0b\x0c\x0e-\x1f]/u.test(text)
  )
    return
  if (origin === undefined && offset === undefined) return { text, scope }
  if (origin === 'file') {
    if (!hasFile) return
  } else if (typeof origin !== 'number' || !Number.isSafeInteger(origin) || origin < 0 || origin >= turns)
    return
  if (offset !== undefined) {
    if (scope !== 'selection' || typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)
      return
    return { text, scope, origin, offset }
  }
  return { text, scope, origin }
}

// Return an independent copy in a fixed property order for exact revision comparison.
function readChat(value: unknown): Chat | undefined {
  if (!record(value, ['id', 'updated', 'draft', 'turns'], ['documents', 'file', 'source', 'messageUpdated']))
    return
  const { id, updated, draft, turns } = value
  const messageUpdated = Object.hasOwn(value, 'messageUpdated') ? value.messageUpdated : undefined
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof updated !== 'number' ||
    !Number.isSafeInteger(updated) ||
    updated < 0 ||
    (messageUpdated !== undefined && !editTimestamp(messageUpdated)) ||
    !text(draft, 4000) ||
    !list(turns)
  )
    return
  const exchanges: Exchange[] = []
  for (const turn of turns) {
    if (!record(turn, ['prompt', 'reply'], ['source']) || !nonblank(turn.prompt, 4000)) return
    const reply = readReply(turn.reply)
    if (!reply) return
    const exchange: Exchange = { prompt: turn.prompt, reply }
    if (Object.hasOwn(turn, 'source') && turn.source !== undefined) {
      const source = readSource(turn.source, exchanges.length, !!value.file)
      if (!source) return
      exchange.source = source
    }
    exchanges.push(exchange)
  }
  const chat: Chat = { id, updated, draft, turns: exchanges }
  if (messageUpdated !== undefined) chat.messageUpdated = messageUpdated
  if (Object.hasOwn(value, 'documents') && value.documents !== undefined) {
    const documents = readDocuments(value.documents, exchanges.length)
    if (!documents) return
    chat.documents = documents
  }
  if (Object.hasOwn(value, 'file') && value.file !== undefined) {
    const file = readFile(value.file)
    if (!file) return
    chat.file = file
  }
  if (Object.hasOwn(value, 'source') && value.source !== undefined) {
    const source = readSource(value.source, exchanges.length, !!chat.file)
    if (!source) return
    chat.source = source
  }
  return chat
}

function inputChat(value: Chat) {
  const chat = readChat(value)
  if (!chat) throw new Error('Invalid Relay chat.')
  return chat
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    // Protect draft edit times from older tabs while keeping the existing store.
    const request = indexedDB.open('relay-chat', 6)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Relay chat storage is busy.'))
    }
    request.onupgradeneeded = ({ oldVersion }) => {
      if (blocked) request.transaction?.abort()
      else if (oldVersion === 0) request.result.createObjectStore(storeName, { keyPath: 'id' })
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open Relay chat storage.'))
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

async function transact<T>(mode: 'readonly' | 'readwrite', start: (store: IDBObjectStore) => () => T) {
  const db = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
      const result = start(tx.objectStore(storeName))
      tx.onabort = () => reject(tx.error ?? new Error('Relay chat storage was interrupted.'))
      tx.oncomplete = () => {
        try {
          resolve(result())
        } catch (error) {
          reject(error)
        }
      }
    })
  } finally {
    db.close()
  }
}

export function loadChat(id: string): Promise<Chat | undefined> {
  return transact('readonly', (store) => {
    const request = store.get(id)
    return () => {
      const row = request.result
      const chat = readChat(row)
      if (row !== undefined && !chat) throw new Error('The saved chat could not be read.')
      return chat
    }
  })
}

export async function listChats(): Promise<Chat[]> {
  return transact('readonly', (store) => {
    const request = store.getAll()
    return () =>
      request.result
        .map((row) => {
          const chat = readChat(row)
          if (!chat) throw new Error('A saved Relay chat could not be read.')
          return chat
        })
        .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
  })
}

function changeChat(id: string, expected: Chat | undefined, next?: Chat) {
  const baseline = JSON.stringify(expected)
  return transact('readwrite', (store) => {
    const request = store.get(id)
    let changed = false
    let unreadable = false
    // The comparison and mutation share a transaction across all tabs.
    request.onsuccess = () => {
      const row = request.result
      const prior = readChat(row)
      if (row !== undefined && !prior) {
        unreadable = true
        return
      }
      if (JSON.stringify(prior) !== baseline) return
      if (next) store.put(next)
      else store.delete(id)
      changed = true
    }
    return () => {
      if (unreadable) throw new Error('A saved Relay chat could not be read.')
      return changed
    }
  })
}

export async function writeChat(next: Chat, expected?: Chat): Promise<boolean> {
  const chat = inputChat(next)
  const prior = expected === undefined ? undefined : inputChat(expected)
  if (prior && (chat.id !== prior.id || chat.updated <= prior.updated)) return false
  return changeChat(chat.id, prior, chat)
}

export async function deleteChat(expected: Chat): Promise<boolean> {
  const prior = inputChat(expected)
  return changeChat(prior.id, prior)
}
