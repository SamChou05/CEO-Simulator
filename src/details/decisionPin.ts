import { unique } from '../records'
import type { Panel, Project, Snapshot } from '../types'

// Only a standalone task in the exact project that owns this frame can use
// the brief shortcut. Check again after every incoming snapshot.
export function currentPinProject(p: Project, panel: Panel, snapshot?: Snapshot) {
  return (
    !p.demo &&
    !p.storageHold &&
    !p.activityStale &&
    !!p.id?.trim() &&
    panel.decisionPin?.project === p.id &&
    (!('project' in panel) || panel.project === p.id) &&
    (!snapshot || (Array.isArray(snapshot.projects) && unique(snapshot.projects, p.id) === p)) &&
    Object.entries(panel).every(
      ([key, value]) => value === undefined || ['kind', 'decisionPin', 'project', 'frameId'].includes(key),
    )
  )
}
