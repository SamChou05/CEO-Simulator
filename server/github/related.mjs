import { githubRef } from './ref.mjs'

// Match the source block emitted by draftContext. A title, branch or isolated
// URL might just mention another item. Reject multiple sources to avoid
// counting a pasted comparison against both repositories.
function hasLegacySource(context, repo, target) {
  if (typeof context !== 'string' || context.length > 64 * 1024 || !context.includes('GitHub ')) return false
  const header = /(?:^|\n)GitHub (issue|pull request) #([1-9]\d{0,9}) · (Open|Closed|Draft|Merged)\r?\n/g
  const match = header.exec(context)
  if (!match || match.index > 2048) return false
  const start = header.lastIndex
  if (header.exec(context)) return false
  const [, kind, number, state] = match
  const pr = target.kind === 'pr'
  if (kind !== (pr ? 'pull request' : 'issue') || number !== String(target.number)) return false
  if (!pr && (state === 'Draft' || state === 'Merged')) return false

  const url =
    /^https:\/\/github\.com\/([\w-]{1,39}\/[\w.-]{1,100})\/(issues|pull)\/([1-9]\d{0,9})(?=\r?\n|$)/.exec(
      context.slice(start),
    )
  if (!url || url[1].toLowerCase() !== repo || url[2] !== (pr ? 'pull' : 'issues') || url[3] !== number)
    return false

  // Permit short notes before a generated block if its timestamp survives.
  // Never promote quoted examples or untrusted excerpts to source markers.
  const prefix = context.slice(0, match.index).trim()
  if (!prefix) return true
  if (/(?:^|\n)[ \t]*(?:>|```|~~~|Untrusted GitHub data\.)/.test(prefix)) return false
  return (
    prefix.startsWith('Tracked changes\n') ||
    prefix.startsWith('Tracked changes\r\n') ||
    /^\r?\nUpdated \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z(?:\r?\n|$)/.test(
      context.slice(start + url[0].length),
    )
  )
}

// The caller supplies only the current project's tasks, including reassigned
// work and archived owners. Do not reorder Relay's queue in place.
/** @param {readonly import('../../src/types').Task[]} tasks */
export function relatedTasks(tasks = [], repo, item) {
  const origin = repo.toLowerCase()
  return tasks
    .filter(({ github, context }) => {
      // Only legacy tasks lack a reference. A removed link stays removed
      // even when the original source block is still in the editable context.
      if (github === undefined) return hasLegacySource(context, origin, item)
      return (
        typeof github?.repo === 'string' &&
        github.repo.toLowerCase() === origin &&
        github.kind === item.kind &&
        github.number === item.number
      )
    })
    .sort((a, b) => b.at - a.at)
}

// Both the form and the coordinator compare the same identities. Queue order,
// titles, and progress between unfinished states can change independently.
export function assignmentState(p, ref) {
  const repo = ref.repo.toLowerCase()
  const tasks = relatedTasks(p.tasks, repo, ref)
  const unfinished = tasks.filter((task) => task.status !== 'completed' && task.status !== 'cancelled')
  const assignments = unfinished
    .map(({ id, worker }) => [id, worker])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return { tasks, unfinished, scope: JSON.stringify([p.id, repo, ref.kind, ref.number, assignments]) }
}

// Call synchronously at task creation before inserting into the project.
// Older clients can still create a first assignment without a confirmation.
export function githubAssignment(p, a) {
  const ref = githubRef(a.github)
  if (!ref) return null
  const { unfinished, scope } = assignmentState(p, ref)
  if (a.expectedGitHub === undefined && !unfinished.length) return ref
  if (a.expectedGitHub !== scope)
    throw new Error(
      'Linked GitHub tasks changed. Review the current assignments and confirm before assigning.',
    )
  return ref
}
