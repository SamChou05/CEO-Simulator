import { useEffect, useMemo, useReducer } from 'react'
import { useLocalText } from '../localDrafts'
import type { Project, Worker } from '../types'
import { attentionState, quietThread, readQuiet, threadKey, type Quiet } from './signals.mjs'

export function useWakeAt(wakeAt: number) {
  const [tick, refresh] = useReducer((n) => n + 1, 0)
  useEffect(() => {
    if (!Number.isFinite(wakeAt)) return
    // Bound the delay for deadlines beyond the browser timer limit.
    const timer = window.setTimeout(refresh, Math.min(2_147_483_647, Math.max(0, wakeAt - Date.now())))
    const check = () => {
      if (Date.now() >= wakeAt) refresh()
    }
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  }, [wakeAt, tick])
}

/** Mount with the current projects, including those whose folders are collapsed. */
export function useAttention(projects: Project[]) {
  const { text, setText, updateText, temporary } = useLocalText('relay:attention:threads:v1')
  const saved = useMemo(() => readQuiet(text), [text])
  const { quiet, required, urgent, keep, wakeAt } = attentionState(projects, saved, Date.now())
  const write = (records: Quiet[]) => setText(records.length ? JSON.stringify(records) : '')
  useWakeAt(wakeAt)

  // Remove woken records permanently. A resolved issue must never cause the
  // old preference to hide the worker again.
  useEffect(() => {
    if (keep.length !== saved.length) write(keep)
  }, [keep, saved])

  function change(project: Project, worker: Worker, minutes?: number | null) {
    const remaining = keep.filter((q) => q.project !== project.id || q.worker !== worker.id)
    if (minutes !== undefined) {
      // Menus can retain an older snapshot while a new approval comes in.
      const p = projects.find((p) => p.id === project.id)
      const w = p?.workers.find((w) => w.id === worker.id)
      if (!p || !w || w.archived || required.has(threadKey(p, w.id))) return
      const now = Date.now()
      remaining.push(quietThread(p, w, minutes === null ? null : now + minutes * 60_000, now))
    }
    write(remaining)
  }

  return {
    temporary,
    settleBatch(rows: { project: Project; worker: Worker }[]) {
      const now = Date.now()
      updateText((latest) => {
        const records = readQuiet(latest)
        const hidden = new Set(records.map((q) => JSON.stringify([q.project, q.worker])))
        for (const { project, worker } of rows) {
          const key = threadKey(project, worker.id)
          if (required.has(key) || hidden.has(key) || worker.archived || worker.run || project.activityStale)
            continue
          records.push(quietThread(project, worker, null, now))
          hidden.add(key)
        }
        return records.length ? JSON.stringify(records) : ''
      })
    },
    urgent,
    quiet,
    reason: (p: Project, w: Worker) => required.get(threadKey(p, w.id)),
    hidden: (p: Project, w: Worker) => quiet.has(threadKey(p, w.id)),
    snooze: (p: Project, w: Worker, minutes = 60) => change(p, w, minutes),
    settle: (p: Project, w: Worker) => change(p, w, null),
    wake: (p: Project, w: Worker) => change(p, w),
  }
}

export type AttentionState = ReturnType<typeof useAttention>
