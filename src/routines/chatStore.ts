export type Reply = {
  text: string
  kind: 'answer' | 'routine' | 'app' | 'coding'
  name: string
  fields: string[]
  instructions: string
}
export type Exchange = { prompt: string; reply: Reply }
export type DraftVersion = { text: string; updated: number; reason: 'revision' | 'restore' | 'manual' }
type ChatDocument = { turn: number; text: string; versions?: DraftVersion[] }
export type Chat = {
  id: string
  updated: number
  draft: string
  turns: Exchange[]
  documents?: ChatDocument[]
}

const storeName = 'chats'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function dataProperty(value: object, key: PropertyKey) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return !!descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
}

function record(value: unknown, keys: string[], optional?: string): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
    return false
  const count = Reflect.ownKeys(value).length
  const hasOptional = count === keys.length + 1 && optional !== undefined && dataProperty(value, optional)
  return (count === keys.length || hasOptional) && keys.every((key) => dataProperty(value, key))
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

function readDocuments(value: unknown, turnCount: number): ChatDocument[] | undefined {
  if (!list(value) || value.length > turnCount) return
  const documents: ChatDocument[] = []
  const seen = new Set<number>()
  for (const document of value) {
    if (!record(document, ['turn', 'text'], 'versions')) return
    const { turn, text } = document
    if (
      typeof turn !== 'number' ||
      !Number.isInteger(turn) ||
      turn < 0 ||
      turn >= turnCount ||
      seen.has(turn) ||
      !draftText(text)
    )
      return
    const saved: ChatDocument = { turn, text }
    if (Object.hasOwn(document, 'versions') && document.versions !== undefined) {
      const versions = readVersions(document.versions)
      if (!versions) return
      saved.versions = versions
    }
    seen.add(turn)
    documents.push(saved)
  }
  return documents
}

// Return an independent copy in a fixed property order for exact revision comparison.
function readChat(value: unknown): Chat | undefined {
  if (!record(value, ['id', 'updated', 'draft', 'turns'], 'documents')) return
  const { id, updated, draft, turns } = value
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof updated !== 'number' ||
    !Number.isSafeInteger(updated) ||
    updated < 0 ||
    !text(draft, 4000) ||
    !list(turns)
  )
    return
  const exchanges: Exchange[] = []
  for (const turn of turns) {
    if (!record(turn, ['prompt', 'reply']) || !nonblank(turn.prompt, 4000)) return
    const reply = readReply(turn.reply)
    if (!reply) return
    exchanges.push({ prompt: turn.prompt, reply })
  }
  const chat = { id, updated, draft, turns: exchanges }
  if (!Object.hasOwn(value, 'documents') || value.documents === undefined) return chat
  const documents = readDocuments(value.documents, exchanges.length)
  if (documents) return { ...chat, documents }
}

function inputChat(value: Chat) {
  const chat = readChat(value)
  if (!chat) throw new Error('Invalid Relay chat.')
  return chat
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    // Protect draft histories from older tabs while keeping the existing store.
    const request = indexedDB.open('relay-chat', 3)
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
