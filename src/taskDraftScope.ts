import { unique } from './records'
import type { Panel, Project, Snapshot } from './types'

// Edits, subtasks and source-backed forms have their own context and retry rules.
// A brief shortcut contributes only a decision ID and revision.
export function standaloneTask(panel: Panel) {
  return (
    panel.kind === 'task' &&
    Object.entries(panel).every(
      ([key, value]) =>
        value === undefined ||
        ['kind', 'project', 'frameId', panel.decisionPin ? 'decisionPin' : 'worker'].includes(key),
    )
  )
}

export function ownsDraft(p: Project, panel: Panel, snapshot?: Snapshot) {
  return (
    !p.demo &&
    !!p.id?.trim() &&
    standaloneTask(panel) &&
    (!panel.decisionPin || panel.decisionPin.project === p.id) &&
    (!('project' in panel) || panel.project === p.id) &&
    (!snapshot || (Array.isArray(snapshot.projects) && unique(snapshot.projects, p.id) === p))
  )
}

export function currentDraftProject(p: Project, panel: Panel, snapshot?: Snapshot) {
  return !p.storageHold && !p.activityStale && ownsDraft(p, panel, snapshot)
}

// The host version includes instructions, the next turn settings and a lead's
// delegation scope. Preserve the local identity checks on older snapshots.
export function draftOwner(p: Project, id: string) {
  const w = unique(p.workers, id)
  if (!w || w.archived) return
  const key = JSON.stringify([
    p.id,
    p.cwd,
    p.branch,
    w.id,
    w.accountId ?? 'default',
    w.name,
    w.role,
    w.cwd,
    w.branch,
    w.lead,
  ])
  return { key, version: w.missionVersion }
}
