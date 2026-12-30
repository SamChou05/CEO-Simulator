type DraftStore = 'questions' | 'edits' | 'feedback' | 'gitReviews'

function open(store: DraftStore) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(
      store === 'feedback'
        ? 'relay-review-feedback'
        : store === 'gitReviews'
          ? 'relay-git-reviews'
          : 'relay-linked-' + store,
      1,
    )
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Draft storage is busy in another window.'))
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

// A successful request alone does not confirm a durable write. Wait for the
// strict transaction to finish before an editor releases quit protection.
export function draftTransactions(store: DraftStore) {
  return async (mode: 'readonly' | 'readwrite', run: (table: IDBObjectStore) => void) => {
    const db = await open(store)
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
        tx.oncomplete = () => resolve()
        tx.onabort = () => reject(tx.error)
        try {
          run(tx.objectStore(store))
        } catch (error) {
          // If retiring an old copy throws synchronously, abandon its
          // replacement too. A retry must start from the same saved state.
          tx.abort()
          reject(error)
        }
      })
    } finally {
      db.close()
    }
  }
}
