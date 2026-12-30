import type { CustomId } from '../desks/types'

export type Routine = { name: string; instructions: string; fields: string[] }
export type Setup = { proposal?: true; prompt: string; appName?: string; routine?: Routine; space?: CustomId }
export type SetupDraft = { id: string; updated: number; setup: Setup }

const storeName = 'setups'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const customPrefix = 'custom-'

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

function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max
}

function customId(value: unknown): value is CustomId {
  return (
    typeof value === 'string' &&
    value.startsWith(customPrefix) &&
    value === value.toLowerCase() &&
    uuid.test(value.slice(customPrefix.length))
  )
}

function readRoutine(value: unknown): Routine | undefined {
  if (!record(value, ['name', 'instructions', 'fields'])) return
  const { name, instructions, fields } = value
  if (
    !text(name, 48) ||
    !text(instructions, 2000) ||
    !Array.isArray(fields) ||
    Object.getPrototypeOf(fields) !== Array.prototype ||
    fields.length < 1 ||
    fields.length > 6 ||
    Reflect.ownKeys(fields).length !== fields.length + 1
  )
    return
  const labels: string[] = []
  for (let i = 0; i < fields.length; i++) {
    if (!dataProperty(fields, i) || !text(fields[i], 60)) return
    labels.push(fields[i])
  }
  return { name, instructions, fields: labels }
}

export function readSetup(value: unknown): Setup | undefined {
  if (!record(value, ['prompt'], ['proposal', 'appName', 'routine', 'space']) || !text(value.prompt, 4000))
    return
  const proposal = Object.hasOwn(value, 'proposal') ? value.proposal : undefined
  const appName = Object.hasOwn(value, 'appName') ? value.appName : undefined
  const routine = Object.hasOwn(value, 'routine') ? value.routine : undefined
  const space = Object.hasOwn(value, 'space') ? value.space : undefined
  if (
    (proposal !== undefined && proposal !== true) ||
    (appName !== undefined && (!text(appName, 48) || routine !== undefined)) ||
    (space !== undefined && !customId(space))
  )
    return

  const setup: Setup = { prompt: value.prompt }
  if (proposal !== undefined) setup.proposal = proposal
  if (appName !== undefined) setup.appName = appName
  if (space !== undefined) setup.space = space
  if (routine !== undefined) {
    const saved = readRoutine(routine)
    if (!saved) return
    setup.routine = saved
  }
  return setup
}

export function readDraft(value: unknown): SetupDraft | undefined {
  if (!record(value, ['id', 'updated', 'setup'])) return
  const { id, updated, setup } = value
  if (
    typeof id !== 'string' ||
    !uuid.test(id) ||
    typeof updated !== 'number' ||
    !Number.isSafeInteger(updated) ||
    updated < 0
  )
    return
  const saved = readSetup(setup)
  if (saved) return { id, updated, setup: saved }
}

function inputDraft(value: SetupDraft) {
  const draft = readDraft(value)
  if (!draft) throw new Error('Invalid workspace setup draft.')
  return draft
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('relay-setups', 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Workspace setup storage is busy.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore(storeName, { keyPath: 'id' })
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open workspace setup storage.'))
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
      tx.onabort = () => reject(tx.error ?? new Error('Workspace setup storage was interrupted.'))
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

export async function listSetups(): Promise<SetupDraft[]> {
  return transact('readonly', (store) => {
    const request = store.getAll()
    return () =>
      request.result
        .map((row) => {
          const draft = readDraft(row)
          if (!draft) throw new Error('A saved workspace setup could not be read.')
          return draft
        })
        .sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id))
  })
}

function changeSetup(id: string, expected: SetupDraft | undefined, next?: SetupDraft) {
  const baseline = JSON.stringify(expected)
  return transact('readwrite', (store) => {
    const request = store.get(id)
    let changed = false
    let unreadable = false
    // Compare the canonical draft and mutate it in the same transaction across tabs.
    request.onsuccess = () => {
      const row = request.result
      const prior = readDraft(row)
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
      if (unreadable) throw new Error('A saved workspace setup could not be read.')
      return changed
    }
  })
}

export async function writeSetup(next: SetupDraft, expected?: SetupDraft): Promise<boolean> {
  const draft = inputDraft(next)
  const prior = expected === undefined ? undefined : inputDraft(expected)
  if (prior && (draft.id !== prior.id || draft.updated <= prior.updated)) return false
  return changeSetup(draft.id, prior, draft)
}

export async function deleteSetup(expected: SetupDraft): Promise<boolean> {
  const prior = inputDraft(expected)
  return changeSetup(prior.id, prior)
}
