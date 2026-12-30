import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { blockedPaneText } from '../../server/pane-sharing.mjs'
import { digest } from '../digest'
import { draftTransactions } from '../linked/draftTransactions'
import { protectWork } from '../protectWork'

export const feedbackLifetime = 30 * 60 * 1000
const feedbackLimit = 16_384

// Secret fields never qualify. Keep recognizable pasted credentials local to the editor too.
const credentials = [
  /-----BEGIN [A-Z0-9 ]{0,64}PRIVATE KEY|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|\bBearer\s+\S+/i,
  /(?:\b|_)(?:api[_-]?key|token|password|secret)["']?\s*[:=]\s*\S/i,
  /\b(?:gh[pousr]_|github_pat_|glpat-|sk-|sk_live_|xox[baprs]-|AIza)[\w-]{16,}/i,
]

export function sensitive(text?: string) {
  return !!text && credentials.some((pattern) => pattern.test(text))
}

export function unsafeFeedback(text: string) {
  return text.length > feedbackLimit || sensitive(text) || blockedPaneText(text)
}

type Copy = { key: string; expires: number }
type Stored = Copy & { project: string; issue: string; identity: string; receipt?: string; text: string }
type Status = 'saving' | 'saved' | 'failed' | 'uncleared'
const transact = draftTransactions('feedback')
const lockName = (key: string) => 'relay:review-feedback:' + key
const listeners = new Set<() => void>()
const backups = new Map<string, ReturnType<typeof backup>>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function valid(row: Stored) {
  return (
    typeof row?.key === 'string' &&
    typeof row.project === 'string' &&
    typeof row.issue === 'string' &&
    typeof row.identity === 'string' &&
    Number.isSafeInteger(row.expires) &&
    row.expires > Date.now() &&
    row.expires <= Date.now() + feedbackLifetime &&
    typeof row.text === 'string' &&
    row.text.length > 0 &&
    !unsafeFeedback(row.text)
  )
}

async function read(key: string) {
  let row: Stored | undefined
  await transact('readonly', (table) => {
    const request = table.get(key)
    request.onsuccess = () => {
      row = request.result
    }
  })
  return row
}

// Ownership lasts through panel changes but ends when the window exits.
// A duplicate tab cannot claim an editor simply by inheriting session storage.
function claim(key: string) {
  return new Promise<() => void>((resolve, reject) => {
    navigator.locks
      .request(lockName(key), { ifAvailable: true }, (lock) => {
        if (!lock) throw Error('Feedback is open elsewhere.')
        return new Promise<void>((release) => resolve(release))
      })
      .catch(reject)
  })
}

function backup(scope: string, project: string, issue: string, existing?: Copy, unlock?: () => void) {
  let storageKey = existing?.key
  const protect = protectWork()
  let status: Status = existing ? 'saved' : 'saving'
  let latest: { text: string; expires: number; copy: string } | null = null
  let writing = false
  let persisted = !!existing
  let retryTimer: number | undefined
  let release = unlock
  let identity: string | undefined
  let receipt: string | undefined

  // Coalesce typing but always process a newer edit or deletion after the
  // previous strict commit. Failed writes stay protected across navigation.
  async function flush() {
    if (writing) return
    clearTimeout(retryTimer)
    writing = true
    protect(true)
    status = 'saving'
    notify()
    while (true) {
      const next = latest
      try {
        // If storage never accepted a write, clearing the editor can
        // release quit protection even when storage is still unavailable.
        if (next || persisted) {
          // Creating a storage key can fail before IndexedDB opens. Let the
          // editor keep the text and retry just like a failed write.
          const key = (storageKey ??= crypto.randomUUID())
          release ??= await claim(key)
          identity ??= await digest(scope)
          if (next) receipt ??= await digest(next.copy)
          if (latest !== next) continue
          await transact('readwrite', (table) => {
            if (next)
              table.put(
                { text: next.text, expires: next.expires, key, project, issue, identity, receipt },
                key,
              )
            else table.delete(key)
          })
          persisted = !!next
        }
        if (latest !== next) continue
        status = 'saved'
        if (!next) {
          release?.()
          backups.delete(scope)
        }
        protect(false)
      } catch {
        if (latest !== next) continue
        status = next ? 'failed' : 'uncleared'
        // The original panel can disappear when the review resolves.
        if (!next) retryTimer = window.setTimeout(flush, 5000)
      }
      writing = false
      notify()
      return
    }
  }

  return {
    state: () => status,
    key: () => storageKey,
    leave() {
      if (writing || !persisted || status !== 'saved' || !release) return false
      release()
      backups.delete(scope)
      notify()
      return true
    },
    retry() {
      if (status === 'failed' || status === 'uncleared') void flush()
    },
    change(next: typeof latest) {
      latest = next
      void flush()
    },
  }
}

export function saveFeedback(
  scope: string,
  project: string,
  issue: string,
  text: string,
  expires: number,
  copy: string,
) {
  if (!scope || !text || unsafeFeedback(text)) return clearFeedback(scope)
  if (!backups.has(scope)) backups.set(scope, backup(scope, project, issue))
  backups.get(scope)!.change({ text, expires, copy })
}

export function clearFeedback(scope: string) {
  backups.get(scope)?.change(null)
}

// Inspect a closed window's copy only after acquiring its lock. Reject stale
// lists, changed results, expired copies and any edit made during the read.
async function restore(scope: string, copy: Copy, accept: (text: string, expires: number) => boolean) {
  const release = await claim(copy.key)
  let kept = false
  try {
    const identity = await digest(scope)
    const row = await read(copy.key)
    if (
      !row ||
      !valid(row) ||
      isRetired(copy) ||
      row.identity !== identity ||
      row.key !== copy.key ||
      row.expires !== copy.expires ||
      backups.has(scope) ||
      !accept(row.text, row.expires)
    )
      return false
    watched.delete(copy.key)
    backups.set(scope, backup(scope, row.project, row.issue, copy, release))
    kept = true
    notify()
    return true
  } finally {
    if (!kept) release()
  }
}

// Keep metadata only for copies found on disk. A replacement snapshot
// invalidates a closed draft even if the original result later returns.
type Reference = Omit<Stored, 'text'>
const watched = new Map<string, Reference>()
const retired = new Map<string, number>()
const isRetired = (copy: Copy) => retired.get(copy.key) === copy.expires
let initial: Promise<void> | undefined

async function scan() {
  const rows: Reference[] = []
  await transact('readwrite', (table) => {
    const request = table.openCursor()
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const row = cursor.value
      if (valid(row) && row.key === cursor.key) {
        const { key, expires, project, issue, identity, receipt } = row
        rows.push({ key, expires, project, issue, identity, receipt })
      } else cursor.delete()
      cursor.continue()
    }
  })
  return rows
}

function retire(row: Reference) {
  if (isRetired(row)) return
  retired.set(row.key, row.expires)
  watched.delete(row.key)
  if (!navigator.locks) return
  // An older window must never delete a newer edit or a live editor's copy.
  void navigator.locks
    .request(lockName(row.key), { ifAvailable: true }, async (lock) => {
      if (!lock) return
      await transact('readwrite', (table) => {
        const request = table.get(row.key)
        request.onsuccess = () => {
          const current = request.result
          if (current?.identity === row.identity && current.expires === row.expires) table.delete(row.key)
        }
      })
    })
    .catch(() => {
      /* Retry cleanup on the next launch. */
    })
}

function watch(rows: Reference[]) {
  for (const row of rows) {
    if (isRetired(row) || watched.get(row.key)?.expires === row.expires) continue
    watched.set(row.key, row)
    window.setTimeout(
      () => {
        if (watched.get(row.key) === row) retire(row)
      },
      Math.max(0, row.expires - Date.now()),
    )
  }
}

export function pruneSavedFeedback(scopeFor: (project: string, issue: string) => string | { copy: string }) {
  initial ??= scan()
    .then(watch)
    .catch(() => {
      initial = undefined
    })
  void initial.then(() => {
    for (const row of watched.values()) {
      const scope = scopeFor(row.project, row.issue)
      if (!scope) retire(row)
      else
        void digest(typeof scope === 'string' ? scope : scope.copy)
          .then((identity) => {
            const expected = typeof scope === 'string' ? row.identity : row.receipt
            if (identity !== expected && watched.get(row.key) === row) retire(row)
          })
          .catch(() => {})
    }
  })
}

async function copies(scope: string, resolved = false) {
  const identity = await digest(scope)
  const rows = await scan()
  const held = new Set((await navigator.locks.query()).held?.map((lock) => lock.name))
  const closed = rows.filter((row) => !held.has(lockName(row.key)) && !isRetired(row))
  watch(closed)
  return closed
    .filter((row) => (resolved ? row.receipt : row.identity) === identity)
    .sort((a, b) => b.expires - a.expires)
}

// Recheck the exact closed copy under its Web Lock before revealing or
// dismissing it. Never adopt a resolved draft as an editor backup.
export async function resolvedFeedback(copy: string) {
  const rows = await copies(copy, true)
  return rows.map((row) => {
    async function access(remove: boolean) {
      const release = await claim(row.key)
      try {
        const saved = await read(row.key)
        if (
          !saved ||
          !valid(saved) ||
          isRetired(row) ||
          saved.key !== row.key ||
          saved.receipt !== row.receipt ||
          saved.identity !== row.identity ||
          saved.expires !== row.expires
        )
          throw Error('Feedback no longer available.')
        if (remove) {
          await transact('readwrite', (table) => table.delete(row.key))
          watched.delete(row.key)
        }
        return saved.text
      } finally {
        release()
      }
    }
    return { key: row.key, expires: row.expires, read: () => access(false), dismiss: () => access(true) }
  })
}

export function useFeedbackStorage(scope: string) {
  const status = useSyncExternalStore(subscribe, () => backups.get(scope)?.state())
  return { status, retry: () => backups.get(scope)?.retry() }
}

export function useFeedbackRecovery(
  scope: string,
  empty: boolean,
  unchanged: () => boolean,
  accept: (text: string, expires: number) => void,
) {
  const restoring = useRef(false)
  const { status, retry: retryStorage } = useFeedbackStorage(scope)
  const [options, setOptions] = useState<Copy[]>([])
  const [problem, report] = useState('')
  const [attempt, refresh] = useState(0)
  // A fresh edit can coexist with an older, unclaimed copy. Check for
  // alternatives on opening or switching drafts, not on every write.
  const current = backups.get(scope)
  useEffect(() => {
    if (!scope || (!empty && !current)) {
      setOptions([])
      report('')
      return
    }
    if (current) report('')
    let active = true
    let timer: number
    const reload = () => refresh((n) => n + 1)
    void copies(scope)
      .then((rows) => {
        if (!active) return
        setOptions(rows)
        const first = rows.at(-1)
        if (first) timer = window.setTimeout(reload, Math.max(1, first.expires - Date.now()))
      })
      .catch(() => {
        if (active && !current) report('Could not check for saved feedback.')
      })
    window.addEventListener('focus', reload)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', reload)
    }
  }, [scope, empty, current, attempt])

  async function resume(copy: Copy) {
    if (restoring.current || !unchanged()) return false
    restoring.current = true
    try {
      if (
        await restore(scope, copy, (text, expires) => {
          if (!unchanged()) return false
          accept(text, expires)
          return true
        })
      )
        return true
    } catch {
      // A second window can claim the copy between listing and clicking.
    } finally {
      restoring.current = false
    }
    // Clearing a newer edit may have listed copies while the abandoned
    // restore still held its lock. Recheck now without refilling the field.
    if (unchanged()) report('This draft changed or is open in another window.')
    refresh((n) => n + 1)
    return false
  }
  function retry() {
    report('')
    if (status) retryStorage()
    else refresh((n) => n + 1)
  }
  return {
    status,
    options: current ? [] : options,
    resume,
    problem,
    retry,
    leave:
      status === 'saved' && current && options.some((row) => row.key !== current.key())
        ? () => backups.get(scope) === current && current.leave()
        : undefined,
  }
}
