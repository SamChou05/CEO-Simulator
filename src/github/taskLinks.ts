import type { GitHubRef, Panel, Project } from '../types'
import { assignmentState } from '../../server/github/related.mjs'

// The confirmation belongs to the pending assignment, never the saved
// GitHub reference, editable task context or local tracking record.
export type GitHubDraftPanel = Panel & { expectedGitHub?: string }

export function linkedTasks(project: Project, github: GitHubRef) {
  return assignmentState(project, github)
}
