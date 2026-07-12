import { useLayoutEffect, useRef, useState } from 'react'
import type { Panel } from '../types'
import type { CheckView } from './Checks'
import { checkContext, checkLimit, type ReproCheck, type useReproChecks } from './repro'
import { deletePicture, storePicture, type Picture, type Slot } from './pictures'

type Store = ReturnType<typeof useReproChecks>

export function sameCheck(left: ReproCheck | undefined, right: ReproCheck) {
  return JSON.stringify(left) === JSON.stringify(right)
}

const stale = 'The checklist changed in another tab. Review it before continuing.'

export function useCheckActions(
  project: string,
  store: Store,
  view: CheckView,
  show: (view: CheckView) => void,
) {
  const [warning, warn] = useState('')
  const [pending, setPending] = useState(false)
  const active = useRef<{ store: Store; view: CheckView } | null>(null)
  useLayoutEffect(() => {
    active.current = { store, view }
    return () => {
      active.current = null
    }
  }, [view, store])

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

  function discard(id: string, slot: Slot, picture?: Picture) {
    if (picture)
      void deletePicture(project, id, slot, picture).catch(() =>
        warn('Could not erase a screenshot. Clearing site data removes it along with other local drafts.'),
      )
  }

  function remove(check: ReproCheck) {
    if (!current(check)) return warn(stale)
    warn('')
    if (store.remove(check.id)) {
      discard(check.id, 'before', check.before)
      discard(check.id, 'latest', check.result?.image)
    }
  }

  // Write a new immutable blob first. A cancelled edit, quota failure or newer
  // retest must never replace the image belonging to the previous observation.
  async function save(check: ReproCheck, image?: Blob) {
    if (pending || view.kind === 'checks' || view.kind === 'confirm') return
    const previous = view.kind === 'create' ? undefined : view.check
    const slot = view.kind === 'retest' ? 'latest' : 'before'
    let picture: Picture | undefined
    warn('')
    if (image) {
      setPending(true)
      const ref = { id: crypto.randomUUID(), addedAt: Date.now() }
      try {
        await storePicture(project, check.id, slot, ref, image)
        picture = ref
      } catch {
        warn('Screenshot not saved. Browser storage is unavailable or full.')
      } finally {
        setPending(false)
      }
    }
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
    let persisted = live.store.save(next)
    if (!persisted && picture) {
      // Session-only text has no durable owner for an IndexedDB entry.
      discard(check.id, slot, picture)
      warn('Screenshot not saved. Browser storage is unavailable or full.')
      next = check
      persisted = live.store.save(next)
    }
    if (persisted && previous) {
      if (previous.before?.id !== next.before?.id) discard(check.id, 'before', previous.before)
      if (previous.result?.image?.id !== next.result?.image?.id)
        discard(check.id, 'latest', previous.result?.image)
    }
    show({ kind: 'checks' })
  }

  function draft(check: ReproCheck): Panel {
    return {
      kind: 'task',
      worker: check.worker,
      contextDraft: checkContext(check),
      previewCheck: {
        key: JSON.stringify([project, check.id, check.before?.id, check.result?.image?.id]),
        current: () => current(check),
        created(id) {
          if (typeof id === 'string' && id.trim() && id.length <= 128 && current(check))
            active.current?.store.save({ ...check, taskId: id })
        },
      },
    }
  }

  return { save, remove, draft, pending, warning }
}
