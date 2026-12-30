export type DesignerCopy = {
  id: string
  scope: string
  kind: 'full' | 'tools' | 'routine' | 'design' | 'layout' | 'proposal'
  text: string
  updated: number
}

export function isDesignerRequest(kind: DesignerCopy['kind']) {
  return kind === 'full' || kind === 'tools' || kind === 'routine'
}

const databaseName = 'relay-designer'
const storeName = 'copies'
const scopeIndex = 'scope'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const customScope = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const codingPrefix = 'coding:'
const fields = ['id', 'scope', 'kind', 'text', 'updated']

function validScope(scope: unknown): scope is string {
  if (typeof scope !== 'string') return false
  if (scope === 'today' || scope === 'content' || scope === 'operations' || customScope.test(scope))
    return true
  if (!scope.startsWith(codingPrefix)) return false
  const id = scope.slice(codingPrefix.length)
  return id.length <= 512 && !!id.trim() && !/[\p{Cc}\p{Cs}\p{Bidi_Control}]/u.test(id)
}

function dataProperty(value: object, key: string) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return !!descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
}

export function readCopy(input: unknown): DesignerCopy | undefined {
  if (
    input === null ||
    typeof input !== 'object' ||
    Object.getPrototypeOf(input) !== Object.prototype ||
    Reflect.ownKeys(input).length !== fields.length ||
    !fields.every((key) => dataProperty(input, key))
  )
    return
  const { id, scope, kind, text, updated } = input as Record<string, unknown>
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    !validScope(scope) ||
    (kind !== 'full' &&
      kind !== 'tools' &&
      kind !== 'routine' &&
      kind !== 'design' &&
      kind !== 'layout' &&
      kind !== 'proposal') ||
    (kind === 'proposal' && !customScope.test(scope)) ||
    typeof text !== 'string' ||
    text.length === 0 ||
    text.length > (isDesignerRequest(kind) ? 4000 : kind === 'proposal' ? 160000 : 4000000) ||
    typeof updated !== 'number' ||
    !Number.isSafeInteger(updated) ||
    updated <= 0
  )
    return
  return { id, scope, kind, text, updated }
}

function inputCopy(input: DesignerCopy) {
  const copy = readCopy(input)
  if (!copy) throw new Error('Invalid designer draft.')
  return copy
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Designer draft storage is busy.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore(storeName, { keyPath: 'id' }).createIndex(scopeIndex, 'scope')
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open designer draft storage.'))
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
      tx.onabort = () => reject(tx.error ?? new Error('Designer draft storage was interrupted.'))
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

export async function listCopies(scope: string): Promise<DesignerCopy[]> {
  if (!validScope(scope)) throw new Error('Invalid designer draft scope.')
  return transact('readonly', (store) => {
    const request = store.index(scopeIndex).getAll(scope)
    return () =>
      request.result
        .map((row) => {
          const copy = readCopy(row)
          if (!copy || copy.scope !== scope) throw new Error('A saved designer draft could not be read.')
          return copy
        })
        .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
  })
}

function changeCopy(id: string, expected: DesignerCopy | undefined, next?: DesignerCopy) {
  return transact('readwrite', (store) => {
    const request = store.get(id)
    let changed = false
    let unreadable = false
    request.onsuccess = () => {
      const row = request.result
      const prior = readCopy(row)
      if (row !== undefined && !prior) {
        unreadable = true
        return
      }
      if (expected) {
        if (
          !prior ||
          prior.id !== expected.id ||
          prior.scope !== expected.scope ||
          prior.kind !== expected.kind ||
          prior.text !== expected.text ||
          prior.updated !== expected.updated
        )
          return
      } else if (prior) return
      if (next) store.put(next)
      else store.delete(id)
      changed = true
    }
    return () => {
      if (unreadable) throw new Error('A saved designer draft could not be read.')
      return changed
    }
  })
}

export async function writeCopy(next: DesignerCopy, expected?: DesignerCopy): Promise<boolean> {
  const copy = inputCopy(next)
  const prior = expected === undefined ? undefined : inputCopy(expected)
  if (
    prior &&
    (copy.id !== prior.id ||
      copy.scope !== prior.scope ||
      copy.kind !== prior.kind ||
      copy.updated <= prior.updated)
  )
    return false
  return changeCopy(copy.id, prior, copy)
}

export async function deleteCopy(expected: DesignerCopy): Promise<boolean> {
  const prior = inputCopy(expected)
  return changeCopy(prior.id, prior)
}
