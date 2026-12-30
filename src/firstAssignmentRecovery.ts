import { projectDefaults } from '../server/project-defaults.mjs'
import type { Project } from './types'
import { readTaskEdit, type TaskEdit } from './firstAssignmentTask'
import { newIntentKey } from './useIntentKey'

export type FirstMode = 'pair' | 'lead'
export type Draft = {
  text: string
  expectedDefaults: ReturnType<typeof projectDefaults>
  mode?: FirstMode
  review?: boolean
  expected?: string
  target?: { branch: string; standalone: boolean; account: string | null }
  task?: TaskEdit
  key?: string
  status?: 'sending' | 'retry' | 'saved'
  worker?: string
  error?: string
}

export const uncertain =
  'Delivery unconfirmed. Retry uses the same request. Discarding a draft won’t cancel accepted work.'

// Keep legacy tab-only retry records readable. A submitted action and an
// editable draft must never be interchangeable after restoring storage.
function parse(value: Draft, legacy = false): Draft | undefined {
  if (!value || typeof value.text !== 'string') return
  const task = value.task === undefined ? undefined : readTaskEdit(value.task)
  if (value.task !== undefined && (!task || value.key !== undefined)) return
  const { text, expected, mode, review, key, expectedDefaults: settings, target } = value
  if (
    (mode !== undefined && mode !== 'pair' && mode !== 'lead') ||
    (review !== undefined && typeof review !== 'boolean') ||
    (expected !== undefined && typeof expected !== 'string') ||
    (legacy && !key) ||
    (key !== undefined &&
      (typeof key !== 'string' ||
        !key.trim() ||
        !text.trim() ||
        (mode && review !== undefined) ||
        (expected !== undefined && !expected.trim()))) ||
    ((!legacy || target !== undefined) &&
      (!target ||
        typeof target.branch !== 'string' ||
        typeof target.standalone !== 'boolean' ||
        (target.account !== null && typeof target.account !== 'string'))) ||
    !settings ||
    typeof settings.model !== 'string' ||
    typeof settings.effort !== 'string' ||
    !Number.isSafeInteger(settings.workerLimit) ||
    settings.isolated !== false ||
    typeof settings.defaultReview !== 'boolean' ||
    (settings.effortPolicy !== undefined && !['medium', 'high'].includes(settings.effortPolicy)) ||
    (settings.workerModel !== undefined && typeof settings.workerModel !== 'string') ||
    (settings.leadModel !== undefined && typeof settings.leadModel !== 'string')
  )
    return
  return {
    text,
    expected,
    mode,
    review,
    target,
    expectedDefaults: projectDefaults(settings as Project),
    task,
    ...(key && { key, status: 'retry' as const, error: uncertain }),
  }
}

type Copy = { slot: string; id: string; updated: number; draft: Draft }
let database: Promise<IDBDatabase> | undefined

function open() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('relay-first-assignments', 1)
    request.onupgradeneeded = () => {
      const store = request.result.createObjectStore('drafts', { keyPath: ['slot', 'id'] })
      store.createIndex('slot', 'slot')
    }
    request.onerror = request.onblocked = () => reject(Error('Draft storage unavailable'))
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
  }).catch((error) => {
    database = undefined
    throw error
  }))
}

// Revisions have unique keys. Two writers replacing the same version both
// keep their edits. Each transaction can retire only its exact predecessor.
async function transact(slot: string, write?: { previous?: string; next?: Copy; claim: boolean }) {
  const db = await open()
  return new Promise<Copy[]>((resolve, reject) => {
    const tx = db.transaction('drafts', write ? 'readwrite' : 'readonly')
    tx.onabort = () => reject(tx.error)
    const store = tx.objectStore('drafts')
    let rows: IDBRequest<Copy[]>
    function finish(apply: boolean) {
      try {
        if (apply && write?.next) store.add(write.next)
        if (apply && write?.previous) store.delete([slot, write.previous])
        rows = store.index('slot').getAll(slot)
      } catch (error) {
        tx.abort()
        reject(error)
      }
    }
    // A missed broadcast must never turn a removed copy into a new assignment.
    if (write?.claim && write.previous) {
      const check = store.getKey([slot, write.previous])
      check.onsuccess = () => finish(check.result !== undefined)
    } else finish(true)
    tx.oncomplete = () =>
      resolve(
        rows.result
          .flatMap((row) => {
            if (row.slot !== slot || typeof row.id !== 'string' || !Number.isSafeInteger(row.updated))
              return []
            const draft = parse(row.draft)
            return draft ? [{ slot, id: row.id, updated: row.updated, draft }] : []
          })
          .sort((a, b) => b.updated - a.updated),
      )
  })
}

let changes: BroadcastChannel | undefined
try {
  changes = new BroadcastChannel('relay:first-assignments')
} catch {}

export class FirstCopies {
  current?: string
  rows: Copy[] = []
  failed = false
  readFailed = false
  private preferred?: string
  private pendingId?: string
  saving = false
  restored = false
  private initialized = false
  private serial = Promise.resolve()
  private version = 0
  private keepPrevious = false
  private selection: string

  constructor(
    readonly slot: string,
    private changed: () => void,
  ) {
    this.selection = slot + ':selection'
  }

  get stale() {
    return !this.saving && !this.failed && !!this.current && !this.rows.some((row) => row.id === this.current)
  }

  // The tab bridges a reload during a save. On commit only the selection
  // token remains. Submitted requests retain their existing exact retry key.
  private remember(draft?: Draft) {
    try {
      if (draft?.key) sessionStorage.setItem(this.slot, JSON.stringify(draft))
      else sessionStorage.removeItem(this.slot)
      if (draft)
        sessionStorage.setItem(
          this.selection,
          JSON.stringify({
            id: this.current,
            pendingId: this.pendingId,
            pending: this.saving || this.failed ? draft : undefined,
          }),
        )
      else sessionStorage.removeItem(this.selection)
    } catch {}
  }

  recover() {
    try {
      const tab = JSON.parse(sessionStorage.getItem(this.selection) || 'null')
      if (typeof tab?.id === 'string') this.preferred = tab.id
      const pending = parse(tab?.pending)
      if (pending) {
        this.current = this.preferred
        this.pendingId = tab.pendingId
        this.failed = true
        this.restored = true
        return pending
      }
      const submitted = parse(JSON.parse(sessionStorage.getItem(this.slot) || 'null'), true)
      if (submitted) {
        this.initialized = true
        this.current = this.preferred
      }
      return submitted
    } catch {}
  }

  watch(restore: (id: string) => void) {
    let mounted = true
    const refresh = () => {
      this.serial = this.serial.then(async () => {
        if (!mounted) return
        try {
          this.rows = await transact(this.slot)
          if (!mounted) return
          this.readFailed = false
          if (!this.initialized && !this.version) {
            this.initialized = true
            const committed = this.rows.find((row) => row.id === this.pendingId)
            if (committed) {
              this.current = committed.id
              this.failed = false
              this.pendingId = undefined
              restore(committed.id)
            } else if (!this.failed && !this.current) {
              const row = this.rows.find((r) => r.id === this.preferred) ?? this.rows[0]
              if (row) restore(row.id)
            }
          }
        } catch {
          this.readFailed = true
        }
        this.changed()
      })
    }
    const receive = (event: MessageEvent) => {
      if (event.data === this.slot) refresh()
    }
    refresh()
    changes?.addEventListener('message', receive)
    window.addEventListener('focus', refresh)
    return () => {
      mounted = false
      changes?.removeEventListener('message', receive)
      window.removeEventListener('focus', refresh)
    }
  }

  select(id: string) {
    const row = this.rows.find((row) => row.id === id)
    if (!row || this.failed || this.saving) return
    this.current = row.id
    this.restored = true
    this.remember(row.draft)
    return row.draft
  }

  save(draft?: Draft, claim?: Draft, fork = false) {
    if (fork) this.keepPrevious = true
    const version = ++this.version
    const data = draft && {
      text: draft.text,
      expected: draft.expected,
      review: draft.review,
      mode: draft.mode,
      expectedDefaults: draft.expectedDefaults,
      key: draft.key,
      target: draft.target,
      task: draft.task,
    }
    const next = data && { id: newIntentKey(), slot: this.slot, updated: Date.now(), draft: data }
    this.pendingId = next?.id
    this.saving = true
    this.failed = false
    this.remember(claim ?? data)
    if (!data) this.restored = false
    this.serial = this.serial.then(async () => {
      if (this.version !== version) return
      const keep = this.keepPrevious
      try {
        if (data?.task && !readTaskEdit(data.task)) throw Error('Cannot save this task draft.')
        const previous = keep ? undefined : this.current
        this.keepPrevious = false
        this.rows = await transact(this.slot, { previous, next, claim: !!claim })
        this.readFailed = false
        this.failed = false
        if (!claim || this.rows.some((row) => row.id === next?.id)) {
          this.current = next?.id
          changes?.postMessage(this.slot)
        }
      } catch {
        if (keep) this.keepPrevious = true
        this.failed = true
      }
      if (this.version === version) {
        this.saving = false
        this.pendingId = undefined
        this.remember(this.failed || this.stale ? (claim ?? data) : data)
        this.changed()
      }
    })
    return this.serial
  }
}
