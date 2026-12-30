import { protectWork } from '../protectWork'
import { hasEdit, newEdit, readEdits, replaceEdit, type Edit } from './edits'
import type { Fields } from './model'

const pendingPrefix = 'relay:linked-record-pending:'
const copyLock = (edit: Edit) => 'relay:linked-open:' + edit.key
const local = new Set<{ name: string }>()

// Register dirty work in the input handler, before awaiting any storage.
// Shared Web Locks make even a stalled/failed save visible to other windows,
// without writing draft text or leaving orphan flags after a crash.
function reserve(project: string, item: string, update: () => void) {
  const entry = { name: pendingPrefix + project + ':' + item }
  local.add(entry)
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  const lock = navigator.locks?.request(entry.name, { mode: 'shared' }, () => held)
  void lock?.catch(() => {})
  update()
  return (notify = true) => {
    local.delete(entry)
    release()
    if (!notify) return
    if (lock) void lock.then(update, update)
    else update()
  }
}

export async function drafts(project: string) {
  // Inspect pending reservations first. A released reservation means its
  // replacement has committed and will be included in the following read.
  const prefix = pendingPrefix + project + ':'
  const locks = await navigator.locks?.query()
  const dirty = new Set<string>()
  for (const { name } of [...(locks?.held ?? []), ...(locks?.pending ?? []), ...local]) {
    if (name?.startsWith(prefix)) dirty.add(name.slice(prefix.length))
  }
  const { edits, cleanupFailed } = await readEdits(project)
  for (const edit of edits) dirty.add(edit.item)
  return { edits, dirty: [...dirty], cleanupFailed }
}

type Phase = 'clean' | 'saving' | 'saved' | 'unconfirmed' | 'failed' | 'removing' | 'removeFailed'

export function recordDraft(project: string, item: string, initial: Edit | undefined, update: () => void) {
  const protect = protectWork()
  const listeners = new Set<() => void>()
  let copy = initial
  let phase: Phase = copy ? 'saved' : 'clean'
  let beforeRemoval: Phase = phase
  let pending: Edit | undefined
  let writing: Promise<void> | undefined
  let release: ReturnType<typeof reserve> | undefined
  let unpin: (() => Promise<void>) | undefined

  // Several windows can open one immutable snapshot. Keep its stored text
  // while another editor still has it open, even if broadcasts are lost.
  function pin() {
    if (unpin || !copy || !navigator.locks || !listeners.size || phase !== 'saved') return
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const locked = navigator.locks
      .request(copyLock(copy), { mode: 'shared' }, () => {
        void verify()
        return held
      })
      .catch(() => {})
    unpin = async () => {
      release()
      await locked
    }
  }

  async function replace(next?: Edit) {
    const previous = copy
    const unlocked = unpin?.()
    unpin = undefined
    if (unlocked) await unlocked
    if (!previous || !navigator.locks) return replaceEdit(previous, next)
    // Avoid waiting for a peer to close. A simultaneous edit starts its
    // own branch and a discard only closes this window's copy.
    await navigator.locks.request(copyLock(previous), { ifAvailable: true }, (lock) =>
      replaceEdit(lock ? previous : undefined, next),
    )
  }

  // Keep the reservation while this copy is open. A peer can retire the
  // durable key and immediately try Undo, before its notification arrives.
  function syncReservation() {
    if (phase !== 'clean' && (phase !== 'saved' || listeners.size)) {
      release ??= reserve(project, item, update)
    } else {
      // Closing an already saved copy leaves its durable reservation in place.
      release?.(phase !== 'saved')
      release = undefined
    }
  }

  function setPhase(next: Phase) {
    phase = next
    protect(phase !== 'clean' && phase !== 'saved')
    syncReservation()
    if (phase === 'saved') {
      pin()
      update()
    }
    for (const listener of listeners) listener()
  }

  async function verify() {
    const checked = copy
    if (!checked || phase !== 'saved') return
    const present = await hasEdit(project, checked).catch(() => false)
    if (!present && listeners.size && checked === copy && phase === 'saved') setPhase('unconfirmed')
  }

  async function flush() {
    while (pending) {
      const next = pending
      pending = undefined
      try {
        await replace(next)
        copy = next
      } catch {
        if (pending) continue
        setPhase('failed')
        break
      }
    }
    if (phase === 'saving') setPhase('saved')
    writing = undefined
  }

  function edit(values: Fields, revision: number, initial?: Fields) {
    pending = newEdit(project, item, revision, values, initial)
    setPhase('saving')
    writing ??= flush()
  }

  async function clear() {
    if (writing) await writing
    if (phase !== 'removeFailed') beforeRemoval = phase
    setPhase('removing')
    try {
      await replace()
      copy = undefined
      setPhase('clean')
      return true
    } catch {
      setPhase('removeFailed')
      return false
    }
  }

  return {
    edit,
    clear,
    async stillSaved() {
      await verify()
      return phase === 'saved'
    },
    cancelRemoval() {
      if (phase === 'removeFailed') {
        setPhase(beforeRemoval)
        void verify()
      }
    },
    current: (): Phase => phase,
    subscribe(listener: () => void) {
      listeners.add(listener)
      syncReservation()
      pin()
      const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('relay:linked') : null
      channel?.addEventListener('message', ({ data }) => {
        if (data === 'drafts:' + project) void verify()
      })
      window.addEventListener('focus', verify)
      window.addEventListener('pageshow', verify)
      void verify()
      return () => {
        listeners.delete(listener)
        if (!listeners.size) {
          void unpin?.()
          unpin = undefined
        }
        channel?.close()
        window.removeEventListener('focus', verify)
        window.removeEventListener('pageshow', verify)
        syncReservation()
      }
    },
    async canClose() {
      await writing
      return phase === 'saved' || phase === 'clean'
    },
  }
}
