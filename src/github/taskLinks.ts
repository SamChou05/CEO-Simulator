import type { GitHubRef, Panel, Project, Worker } from '../types'
import type { Signals } from './watch'
import { assignmentState } from '../../server/github/links.mjs'

// The confirmation belongs to the pending assignment, never the saved
// GitHub reference, editable task context or local tracking record.
export type GitHubDraftPanel = Panel & { expectedGitHub?: string; watchSignals?: Signals }

export function linkedTasks(project: Project, github: GitHubRef) {
  return assignmentState(project, github)
}

// The host already publishes the effective agent and checkout version for
// mission review. Older snapshots and the demo omit it.
export function linkedOwnerVersion(worker?: Worker & { missionVersion?: string }) {
  return worker?.missionVersion
}

export function taskOwner(workers: Worker[], id: string) {
  const owner = workers.find((worker) => worker.id === id)
  return owner ? owner.name + (owner.archived ? ' (archived)' : '') : 'Owner unavailable'
}
