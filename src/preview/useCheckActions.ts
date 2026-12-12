import { useLayoutEffect, useRef, useState } from 'react'
import type { Panel, Project } from '../types'
import { currentTaskReceipt } from './taskReceipt'
import type { CheckView } from './Checks'
import {
  checkContext,
  checkLimit,
  checklistChanged,
  taskLinks,
  type ReproCheck,
  type useReproChecks,
} from './repro'
import { deletePicture, storePicture, type Picture, type Slot } from './pictures'

type Store = ReturnType<typeof useReproChecks>

export function sameCheck(left: ReproCheck | undefined, right: ReproCheck) {
  return JSON.stringify(left) === JSON.stringify(right)
}

export function useCheckActions(p: Project, store: Store, view: CheckView, show: (view: CheckView) => void) {
  const project = p.id
  const [warning, warn] = useState('')
  const [pending, setPending] = useState(false)
  const stale = store.temporary
    ? 'The checklist changed in another tab. Copy your unsaved edits, then reload to review it.'
    : checklistChanged
  const active = useRef<{ p: Project; store: Store; view: CheckView } | null>(null)
  useLayoutEffect(() => {
    active.current = { p, store, view }
    return () => {
      active.current = null
    }
  }, [p, view, store])

  function current(check: ReproCheck) {
    const live = active.current?.store
    return (
      !!live &&
      live.current() &&
      sameCheck(
        live.checks.find((c) => c.id === check.id),
        check,
      )
    )
  }

  function canOpen() {
    // A storage event can still be queued at the instant of confirmation.
    const ok = store.current()
    warn(ok ? '' : stale)
    return ok
  }

  function discard(id: string, slot: Slot, picture?: Picture) {
    if (picture)
      void deletePicture(project, id, slot, picture).catch(() =>
        warn('Could not erase a screenshot. Clearing site data removes it along with other local drafts.'),
      )
  }

  function remove(check: ReproCheck) {
    void store.withLock(() => {
      if (!current(check)) return warn(stale)
      warn('')
      if (active.current?.store.remove(check.id)) {
        discard(check.id, 'before', check.before)
        discard(check.id, 'latest', check.result?.image)
      }
    })
  }

  // Write a new immutable blob first. A cancelled edit, quota failure or newer
  // retest must never replace the image belonging to the previous observation.
  async function save(check: ReproCheck, image?: Blob) {
    if (pending || view.kind === 'checks' || view.kind === 'confirm' || view.expired) return
    if (view.kind === 'retest' && view.receipt && !currentTaskReceipt(p, check, view.receipt))
      return warn(stale)
    if (!store.current()) return warn(stale)
    const slot = view.kind === 'retest' ? 'latest' : 'before'
    let picture: Picture | undefined
    warn('')
    setPending(true)
    if (image) {
      const ref = { id: crypto.randomUUID(), addedAt: Date.now() }
      try {
        await storePicture(project, check.id, slot, ref, image)
        picture = ref
      } catch {
        warn('Screenshot not saved. Browser storage is unavailable or full.')
      }
    }
    try {
      await store.withLock(() => finish(check, slot, picture))
    } finally {
      setPending(false)
    }
  }

  function finish(check: ReproCheck, slot: Slot, picture?: Picture) {
    // A newer attempt or a reassignment during image storage invalidates
    // the review even if the browser-local check itself hasn't changed.
    if (view.kind === 'retest' && view.receipt) {
      if (!active.current || !currentTaskReceipt(active.current.p, check, view.receipt)) {
        discard(check.id, slot, picture)
        return
      }
      if (check.result) check = { ...check, result: { ...check.result, receipt: view.receipt } }
    }
    const previous = view.kind === 'create' || view.kind === 'checks' ? undefined : view.check
    const live = active.current
    if (
      live?.view !== view ||
      !live.store.current() ||
      (previous
        ? !current(previous)
        : live.store.checks.length >= checkLimit || live.store.checks.some((c) => c.id === check.id))
    ) {
      discard(check.id, slot, picture)
      if (live?.view === view && !live.store.current()) warn(stale)
      return
    }
    let next = { ...check }
    if (picture) {
      if (slot === 'latest' && next.result) next.result = { ...next.result, image: picture }
      else next.before = picture
    }
    const persisted = live.store.save(next, picture ? check : undefined)
    if (persisted === undefined) {
      discard(check.id, slot, picture)
      return warn(stale)
    }
    if (picture && persisted !== true) {
      // Session-only text has no durable owner for an IndexedDB entry.
      discard(check.id, slot, picture)
      warn('Screenshot not saved. Browser storage is unavailable or full.')
      next = check
    }
    if (persisted && previous) {
      if (previous.before?.id !== next.before?.id) discard(check.id, 'before', previous.before)
      if (previous.result?.image?.id !== next.result?.image?.id)
        discard(check.id, 'latest', previous.result?.image)
    }
    show({ kind: 'checks', reveal: check.id })
  }

  function draft(check: ReproCheck, worker: string): Panel {
    return {
      kind: 'task',
      worker,
      evidenceKind: 'preview',
      contextDraft: checkContext(check),
      previewCheck: {
        key: JSON.stringify([
          project,
          check.id,
          check.taskId,
          check.editVersion,
          check.before?.id,
          check.result?.image?.id,
        ]),
        current: () => current(check),
        created(id) {
          if (typeof id !== 'string' || !id.trim() || id.length > 128) return
          // Closing the pane does not cancel an acknowledged assignment.
          // Only update the captured store when its persisted copy is unchanged.
          return store.withLock(() => {
            const live = active.current?.store
            const latest = live ?? store
            if (live ? current(check) : latest.current()) latest.save({ ...check, ...taskLinks(check, id) })
          })
        },
      },
    }
  }

  return { save, remove, draft, pending, warning, canOpen }
}
