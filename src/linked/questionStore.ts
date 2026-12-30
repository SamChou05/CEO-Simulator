import { blockedPaneText } from '../../server/pane-sharing.mjs'
import { validPrompt } from './request'

export type SavedQuestion = { text: string; at: number }

export function blocked(text: string) {
  return !validPrompt(text) || blockedPaneText(text)
}

function parse(value: unknown): SavedQuestion | undefined {
  if (!value || typeof value !== 'object') return
  const { text, at } = value as SavedQuestion
  if (validPrompt(text) && text && !blocked(text) && Number.isSafeInteger(at) && at > 0 && at < 8.64e15)
    return { text, at }
}

const store = 'questions'

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('relay-linked-questions', 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject()
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore(store)
    }
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
    request.onerror = () => reject(request.error)
  })
}

// A successful request alone does not confirm a durable write. In particular,
// WebKit can lose a recent localStorage change on abrupt process termination.
async function transact(mode: IDBTransactionMode, run: (table: IDBObjectStore) => void) {
  const db = await open()
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(store, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
      run(tx.objectStore(store))
    })
  } finally {
    db.close()
  }
}

const slot = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function questionStore(project: string) {
  const old = 'relay:linked-question:v2:' + project + ':'
  const prefix = 'relay:linked-question:v3:' + project + ':'
  const matches = (key: unknown): key is string =>
    typeof key === 'string' &&
    (key.startsWith(prefix) || key.startsWith(old)) &&
    slot.test(key.slice(prefix.length))

  function legacy(key: string) {
    const raw = localStorage.getItem(key)
    if (!raw) return
    try {
      return parse(JSON.parse(raw))
    } catch {}
  }

  async function read(key: string) {
    let value: unknown
    await transact('readonly', (table) => {
      const request = table.get(key)
      request.onsuccess = () => {
        value = request.result
      }
    })
    return value === undefined && key.startsWith(old) ? legacy(key) : parse(value)
  }

  async function list() {
    const rows = new Map<string, SavedQuestion | undefined>()
    await transact('readonly', (table) => {
      for (const start of [prefix, old]) {
        const request = table.openCursor(IDBKeyRange.bound(start, start + '\uffff'))
        request.onsuccess = () => {
          const cursor = request.result
          if (!cursor) return
          if (matches(cursor.key)) rows.set(cursor.key, parse(cursor.value))
          cursor.continue()
        }
      }
    })
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (matches(key) && key.startsWith(old) && !rows.has(key)) rows.set(key, legacy(key))
    }
    return rows
  }

  async function save(key: string, row: SavedQuestion | null) {
    // A migrated v2 slot retains its lock name. A text-free deletion marker
    // prevents an interrupted legacy cleanup from reviving a cleared question.
    const migrated = key.startsWith(old)
    await transact('readwrite', (table) => {
      if (row || migrated) table.put(row, key)
      else table.delete(key)
    })
    if (migrated) localStorage.removeItem(key)
  }

  return {
    matches,
    fresh: () => prefix + crypto.randomUUID(),
    isCurrent: (key: string) => key.startsWith(prefix),
    read,
    list,
    save,
  }
}
