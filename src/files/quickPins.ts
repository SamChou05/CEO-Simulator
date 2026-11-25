import { useEffect, useMemo, useState } from 'react'
import { digest } from '../digest'
import { unique } from '../records'
import type { Project } from '../types'
import { fileScope, readPins, stableFileBranch, subscribeShortcuts, type LinePin } from './shortcuts'

type Target = { worker: string; branch: string; scope: string }
export type QuickPin = Target & { path: string; lines?: LinePin }

// The palette has only a snapshot. Session-bound pins (including detached
// HEAD) stay in Files, where a listing can supply the server checkout ID.
export function pinTarget(p: Project, worker = ''): Target | undefined {
  if (!p.id || !p.cwd || p.demo) return
  const owner = unique(p.workers, worker)
  if (worker && (!owner?.cwd || owner.archived)) return
  const branch = worker ? owner?.branch : p.branch
  if (!stableFileBranch(branch)) return
  return { worker, branch, scope: fileScope(p, worker, { branch, checkoutId: '' }) }
}

const empty: QuickPin[] = []
export function useQuickPins(p: Project | undefined) {
  // Activity and chat refreshes should not restart the local lookup. Drop
  // outdated rows synchronously when a checkout or its ownership changes.
  const signature = useMemo(() => {
    if (!p || p.demo || !p.cwd) return '[]'
    const targets = ['', ...p.workers.map((w) => w.id).filter(Boolean)]
      .map((worker) => pinTarget(p, worker))
      .filter(Boolean)
    return JSON.stringify(targets)
  }, [p])
  const [saved, setSaved] = useState<{ signature: string; pins: QuickPin[] }>()
  const available = signature !== '[]' && !!globalThis.crypto?.subtle
  useEffect(() => {
    if (!available) return
    let active = true
    let unsubscribe: (() => void) | undefined
    const owners: Target[] = JSON.parse(signature)
    Promise.all(owners.map(({ scope }) => digest(scope))).then(
      (keys) => {
        if (!active) return
        function update() {
          const pins: QuickPin[] = []
          for (const [i, key] of keys.entries()) {
            const { paths, lines } = readPins(key)
            for (const path of paths) pins.push({ ...owners[i], path })
            for (const item of lines) pins.push({ ...owners[i], path: item.path, lines: item })
          }
          setSaved({ signature, pins })
        }
        unsubscribe = subscribeShortcuts(update)
        update()
      },
      () => {
        // Keep non-file commands usable if the local identity lookup fails.
        if (active) setSaved({ signature, pins: empty })
      },
    )
    return () => {
      active = false
      unsubscribe?.()
    }
  }, [signature, available])
  const ready = saved?.signature === signature
  return { pins: available && ready ? saved.pins : empty, loading: available && !ready }
}
