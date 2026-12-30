import { Activity, BookOpen, FilePenLine, MessagesSquare, Search, SquareTerminal, Wrench } from 'lucide-react'
import type { Project, Worker } from '../types'
import type { Action } from '../spriteActions'
import { reportedTurn } from './observations'

const operations = {
  command: [SquareTerminal, 'command', 'commands'],
  file: [FilePenLine, 'file change', 'file changes'],
  tool: [Wrench, 'tool call', 'tool calls'],
  search: [Search, 'web search', 'web searches'],
  message: [MessagesSquare, 'message action', 'message actions'],
  lookup: [BookOpen, 'context lookup', 'context lookups'],
} as const

export function turnActivity(p: Project, w: Worker) {
  const report = reportedTurn(p, w)
  const { phase, activity } = report
  // The server orders categories by latest start. "since" is the earliest
  // open item in a category, so sorting by it would show the wrong icon.
  const groups = Array.isArray(activity)
    ? activity.flatMap((row) => {
        if (!row || typeof row.kind !== 'string' || !Object.hasOwn(operations, row.kind)) return []
        const { kind, count, since } = row
        if (
          !Number.isSafeInteger(count) ||
          count < 1 ||
          !Number.isSafeInteger(since) ||
          since <= 0 ||
          !Number.isFinite(new Date(since).valueOf())
        )
          return []
        const [Icon, one, many] = operations[kind]
        return [{ kind, Icon, count, since, label: count + ' ' + (count === 1 ? one : many) }]
      })
    : []
  const summary = groups.length ? 'Open now · ' + groups.map((g) => g.label).join(', ') : undefined
  const total = groups.reduce((sum, g) => sum + g.count, 0)
  // Thinking is the visual for a confirmed active turn between operations.
  // A held or stale turn has no activity property, even when a run remains.
  const action: Action | undefined =
    'activity' in report && !w.archived && !w.run?.reservingQuestion
      ? groups.length
        ? 'working'
        : 'thinking'
      : undefined
  return { phase, groups, summary, total, action }
}

export function DeskSignal({
  signal,
  worker,
  inspect,
}: {
  signal: ReturnType<typeof turnActivity>
  worker: Worker
  inspect: (trigger: HTMLButtonElement, w: Worker) => void
}) {
  const { phase, groups, summary, total } = signal
  const Icon = groups[0]?.Icon ?? Activity
  const description = [phase, summary].filter(Boolean).join(' · ')
  return (
    <button
      className="desk-pulse"
      data-operation={groups[0]?.kind}
      aria-label={'Activity for ' + worker.name}
      aria-description={description}
      aria-haspopup="dialog"
      title={worker.name + ' · ' + description + ' · View activity'}
      onClick={(e) => inspect(e.currentTarget, worker)}
    >
      <Icon size={15} aria-hidden="true" />
      {total > 1 && <span aria-hidden="true">{total > 9 ? '9+' : total}</span>}
    </button>
  )
}

// Compact the same ordered groups as the desk. The overflow count is the
// number of other open operations, not the number of categories.
export function ThreadOperations({
  signal,
  files,
}: {
  signal: ReturnType<typeof turnActivity>
  files?: string
}) {
  const [first, second] = signal.groups
  const more = signal.total - first.count
  return (
    <small className="thread-operations">
      <span className="thread-live" aria-hidden="true" data-many={signal.groups.length > 2 || undefined}>
        <first.Icon size={13} />
        <span>
          {first.label}
          {second && (
            <>
              <span className="thread-extra">
                {' · ' + second.label}
                {more > second.count && ' +' + (more - second.count)}
              </span>
              <span className="thread-rest">{' +' + more}</span>
            </>
          )}
        </span>
      </span>
      {files && (
        <span className="thread-files" title="Assignment files">
          {files}
        </span>
      )}
    </small>
  )
}
