import { isScreenshot } from './screenshot'
import { checkLimit } from './repro'

export type Picture = { id: string; addedAt: number }
export type Slot = 'before' | 'latest'

const store = 'screenshots'

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('relay-preview', 1)
    // A blocked open may resume even after the caller has fallen back to text.
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Screenshot storage is busy.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore(store)
    }
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

async function transact<T>(mode: IDBTransactionMode, run: (shots: IDBObjectStore) => IDBRequest<T>) {
  const db = await openDatabase()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(store, mode)
      transaction.onabort = transaction.onerror = () =>
        reject(transaction.error ?? new Error('Could not access screenshot storage.'))
      const request = run(transaction.objectStore(store))
      // A request can succeed and still fail to commit, for example at quota.
      transaction.oncomplete = () => resolve(request.result)
    })
  } finally {
    db.close()
  }
}

export async function storePicture(
  project: string,
  checkId: string,
  slot: Slot,
  picture: Picture,
  blob: Blob,
) {
  if (!isScreenshot(blob)) throw new Error('Invalid screenshot.')
  // Two slots per check and one in-flight replacement. Count in the same
  // transaction so crashes or multiple tabs cannot build up unbounded blobs.
  await transact('readwrite', (shots) => {
    const count = shots.count(IDBKeyRange.bound([project], [project, []]))
    count.onsuccess = () => {
      if (count.result >= 2 * checkLimit + 1) return shots.transaction.abort()
      try {
        shots.add(blob, [project, checkId, slot, picture.id])
      } catch {
        shots.transaction.abort()
      }
    }
    return count
  })
}

export async function readPicture(project: string, checkId: string, slot: Slot, picture: Picture) {
  const blob = await transact('readonly', (shots) => shots.get([project, checkId, slot, picture.id]))
  return isScreenshot(blob) ? blob : undefined
}

export async function deletePicture(project: string, checkId: string, slot: Slot, picture: Picture) {
  await transact('readwrite', (shots) => shots.delete([project, checkId, slot, picture.id]))
}
