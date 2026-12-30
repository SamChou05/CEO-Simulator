export type AppSession = {
  id: string
  app: string
  signature: string
  checkpoint: string
  updated: number
  reviewed?: true
}

const databaseName = 'relay-frontend-sessions'
const storeName = 'sessions'
const scopeIndex = 'space'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const scopedUuid = /^(?:custom-|coding:)[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

function validSpace(space: string) {
  return (
    typeof space === 'string' &&
    (['today', 'content', 'operations', 'coding:demo'].includes(space) || scopedUuid.test(space))
  )
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function validatedSession(input: unknown): AppSession | undefined {
  if (!object(input)) return
  const { id, app, signature, checkpoint, updated } = input
  const reviewed = Object.hasOwn(input, 'reviewed')
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof app !== 'string' ||
    typeof signature !== 'string' ||
    signature.length > 512000 ||
    typeof checkpoint !== 'string' ||
    checkpoint.length > 131072 ||
    typeof updated !== 'number' ||
    !Number.isSafeInteger(updated) ||
    updated < 0 ||
    (reviewed && input.reviewed !== true)
  )
    return
  try {
    if (!object(JSON.parse(signature)) || !Array.isArray(JSON.parse(checkpoint))) return
  } catch {
    return
  }
  const session = { id, app, signature, checkpoint, updated }
  return reviewed ? { ...session, reviewed: true } : session
}

function storedSession(space: string, row: unknown) {
  if (object(row) && row.space === space) return validatedSession(row)
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    // Older tabs interpret every row as an automatic session. Require the
    // current version before exposing reviewed copies in the existing store.
    const request = indexedDB.open(databaseName, 2)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Workspace session storage is busy.'))
    }
    request.onupgradeneeded = ({ oldVersion }) => {
      if (blocked) request.transaction?.abort()
      else if (oldVersion === 0)
        request.result
          .createObjectStore(storeName, { keyPath: ['space', 'id'] })
          .createIndex(scopeIndex, 'space')
    }
    request.onerror = () => reject(request.error)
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
      tx.onabort = () => reject(tx.error ?? new Error('Workspace session storage was interrupted.'))
      // A successful request can still be rolled back before the transaction commits.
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

async function changeSession(space: string, input: AppSession, action: 'put' | 'remove') {
  try {
    if (!validSpace(space)) return false
    const session = validatedSession(input)
    if (!session) return false
    const key = [space, session.id]
    return await transact('readwrite', (store) => {
      const request = store.get(key)
      let changed = false
      // Compare and mutate in one transaction so another tab cannot change this record between them.
      request.onsuccess = () => {
        const raw = request.result
        const prior = storedSession(space, raw)
        if (raw !== undefined && prior?.id !== session.id) return
        if (action === 'put') {
          // Reviewed copies are created once with their own ID.
          if (prior && (prior.reviewed || session.reviewed || session.updated <= prior.updated)) return
          store.put({ space, ...session })
        } else {
          if (
            prior?.updated !== session.updated ||
            prior.app !== session.app ||
            prior.signature !== session.signature ||
            prior.checkpoint !== session.checkpoint ||
            prior.reviewed !== session.reviewed
          )
            return
          store.delete(key)
        }
        changed = true
      }
      return () => changed
    })
  } catch {
    return false
  }
}

export function putSession(space: string, session: AppSession): Promise<boolean> {
  return changeSession(space, session, 'put')
}

export async function listSessions(space: string): Promise<AppSession[]> {
  if (!validSpace(space)) throw new Error('Invalid workspace session scope.')
  return transact('readonly', (store) => {
    const request = store.index(scopeIndex).getAll(space)
    return () =>
      request.result
        .map((row) => {
          const session = storedSession(space, row)
          if (!session) throw new Error('A saved workspace session could not be read.')
          return session
        })
        .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
  })
}

export function removeSession(space: string, session: AppSession): Promise<boolean> {
  return changeSession(space, session, 'remove')
}
