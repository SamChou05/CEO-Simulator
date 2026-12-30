import { protectWork } from '../protectWork'
import { newEdit, readEdits, replaceEdit, type Edit } from './edits'
import type { Fields } from './model'

const pendingPrefix = 'relay:linked-record-pending:'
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
  return () => {
    local.delete(entry)
    release()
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

type Phase = 'clean' | 'saving' | 'saved' | 'failed' | 'removing' | 'removeFailed'

export function recordDraft(project: string, item: string, initial: Edit | undefined, update: () => void) {
  const protect = protectWork()
  const listeners = new Set<() => void>()
  let copy = initial
  let phase: Phase = copy ? 'saved' : 'clean'
  let beforeRemoval: Phase = phase
  let pending: Edit | undefined
  let writing: Promise<void> | undefined
  let release: (() => void) | undefined

  function setPhase(next: Phase) {
    phase = next
    const unsafe = !['clean', 'saved'].includes(phase)
    protect(unsafe)
    if (unsafe) release ??= reserve(project, item, update)
    else {
      release?.()
      release = undefined
    }
    for (const listener of listeners) listener()
  }

  async function flush() {
    while (pending) {
      const next = pending
      pending = undefined
      try {
        await replaceEdit(copy, next)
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

  function edit(values: Fields, revision: number) {
    pending = newEdit(project, item, revision, values)
    setPhase('saving')
    writing ??= flush()
  }

  async function clear() {
    if (writing) await writing
    if (phase !== 'removeFailed') beforeRemoval = phase
    setPhase('removing')
    try {
      await replaceEdit(copy)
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
    cancelRemoval() {
      if (phase === 'removeFailed') setPhase(beforeRemoval)
    },
    current: (): Phase => phase,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async canClose() {
      await writing
      return phase === 'saved' || phase === 'clean'
    },
  }
}
