import type { Task } from '../types'
import type { Item } from './model'

type Target = Pick<Item, 'kind' | 'number'>

// Match the source block emitted by draftContext. A title, branch or isolated
// URL might just mention another item. Reject multiple sources to avoid
// counting a pasted comparison against both repositories.
function hasLegacySource(context: string, repo: string, target: Target) {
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
export function relatedTasks(tasks: readonly Task[] = [], repo: string, item: Target): Task[] {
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
