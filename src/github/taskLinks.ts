import type { GitHubRef, Panel, Project, Worker } from '../types'
import { assignmentState } from '../../server/github/related.mjs'

// The confirmation belongs to the pending assignment, never the saved
// GitHub reference, editable task context or local tracking record.
export type GitHubDraftPanel = Panel & { expectedGitHub?: string }

export function linkedTasks(project: Project, github: GitHubRef) {
  return assignmentState(project, github)
}

export function taskOwner(workers: Worker[], id: string) {
  const owner = workers.find((worker) => worker.id === id)
  return owner ? owner.name + (owner.archived ? ' (archived)' : '') : 'Owner unavailable'
}
