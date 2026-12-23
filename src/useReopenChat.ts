import { useLayoutEffect, useRef } from 'react'
import { unique } from './records'
import { resolveSplit, splitChats } from './splitChatTarget'
import { turnAccounts } from './TurnSettings'
import type { Panel, Project, Snapshot, Worker } from './types'
import type { PanelFrame } from './usePinnedFiles'
import { turnAccount } from './work/threadAccount'

const key = 'relay:open-chat:v1'

// Never persist a panel. It can carry receipt excerpts, a path, or a callback.
// Only a fresh chat for exactly the same agent(s) may be reconstructed.
function address(snapshot: Snapshot, project: Project, worker: Worker) {
  const { profile, provider } = turnAccount(worker, turnAccounts(snapshot))
  if (project.demo || project.storageHold || worker.archived || !profile || profile.accountChanged) return
  return [worker.id, provider, profile.id, worker.codex ?? null]
}

function remember(snapshot: Snapshot, panel?: PanelFrame) {
  if (!panel || (panel.kind !== 'thread' && panel.kind !== 'splitChats')) return
  const project = unique(snapshot.projects, panel.project)
  if (!project) return
  const workers =
    panel.kind === 'thread' ? [unique(project.workers, panel.id)] : resolveSplit(project, panel, snapshot)
  const ids = workers?.map((w) => w && address(snapshot, project, w))
  if (!ids?.every(Boolean)) return
  return JSON.stringify([project.id, ids])
}

function resolve(snapshot: Snapshot, text: string) {
  if (text.length > 8192) return
  const [id, ids] = JSON.parse(text)
  const project = unique(snapshot.projects, id)
  if (!project || !Array.isArray(ids) || ![1, 2].includes(ids.length)) return
  const workers: Worker[] = []
  for (const saved of ids) {
    if (!Array.isArray(saved)) return
    const worker = unique(project.workers, saved[0])
    if (
      !worker ||
      workers.includes(worker) ||
      JSON.stringify(address(snapshot, project, worker)) !== JSON.stringify(saved)
    )
      return
    workers.push(worker)
  }
  const panel: Panel =
    workers.length === 2 ? splitChats(project, workers[0], workers[1]) : { kind: 'thread', id: workers[0].id }
  return { project, panel }
}

export function useReopenChat(
  snapshot: Snapshot | undefined,
  panel: PanelFrame | undefined,
  enabled: boolean,
  restore: (project: Project, panel: Panel) => void,
) {
  const initial = useRef(true)
  const record = enabled && snapshot ? remember(snapshot, panel) : undefined
  useLayoutEffect(() => {
    if (!snapshot) return
    // Only consider the first snapshot. A later reconnect must never take over navigation.
    const first = initial.current
    initial.current = false
    try {
      const previous = first && enabled && !panel && sessionStorage.getItem(key)
      if (record) sessionStorage.setItem(key, record)
      else sessionStorage.removeItem(key)
      if (previous) {
        const target = resolve(snapshot, previous)
        if (target) restore(target.project, target.panel)
      }
    } catch {
      // Corrupt or unavailable tab storage leaves normal startup intact.
    }
  }, [!!snapshot, record, enabled])
}
