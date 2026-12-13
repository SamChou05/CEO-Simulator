import {
  Activity,
  ClipboardList,
  FilePenLine,
  MessagesSquare,
  Notebook,
  SquareTerminal,
  TriangleAlert,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { observation } from './office/observations'
import { commandPreview } from './work/sidebarEvents'
import type { activityLabels } from './work/activityLabels'
import { ProjectName } from './ProjectName'
import { Avatar } from './Avatar'
import { by, destination, elapsed, label } from './model'
import type { Log, Project } from './types'
import type { Go } from './Work'

export function Face({ p, id, size = 28 }: { p: Project; id?: string; size?: number }) {
  const w = by(p, id)
  return w ? (
    <Avatar skin={w.skin} size={size} />
  ) : (
    <span style={{ width: size }} className="user-badge">
      {id ? '?' : 'Y'}
    </span>
  )
}

// Only fixed labels and valid timestamps may reach the private sidebar.
const categories = new Map<string, [string, LucideIcon]>([
  ['command', ['Command event', SquareTerminal]],
  ['file', ['File change event', FilePenLine]],
  ['message', ['Message update', MessagesSquare]],
  ['handoff', ['Handoff update', MessagesSquare]],
  ['question', ['Question', MessagesSquare]],
  ['reply', ['Reply recorded', MessagesSquare]],
  ['steer', ['Direction update', MessagesSquare]],
  ['task', ['Task update', ClipboardList]],
  ['mission', ['Mission update', ClipboardList]],
  ['decision', ['Decision update', Notebook]],
  ['note', ['Note update', Notebook]],
  ['brief', ['Project brief', Notebook]],
  ['lookup', ['Brief lookup', Notebook]],
  ['worker', ['Agent update', Users]],
  ['issue', ['Inbox update', TriangleAlert]],
  ['warning', ['Warning', TriangleAlert]],
])

export function FeedTime({ at }: { at: number }) {
  if (!Number.isSafeInteger(at) || at <= 0 || !Number.isFinite(new Date(at).valueOf())) return null
  return <time title={new Date(at).toLocaleString()}>{elapsed(at)}</time>
}

export function fullEventRows(labels: ReturnType<typeof activityLabels>, go: Go) {
  return ({ p, e }: { p: Project; e: Log }) => {
    const project = labels.project(p)
    return (
      <EventRow
        key={JSON.stringify([p.id, e.id])}
        p={p}
        e={e}
        go={go}
        full
        projectName={
          project?.tag ? (
            <ProjectName name={project.name} tag={project.tag} />
          ) : (
            (project?.name ?? 'Project unavailable')
          )
        }
        assignment={labels.assignment(p, e)}
        workerName={labels.worker(p, e.worker)}
      />
    )
  }
}

const readable = { whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: '100%' } as const

export function EventRow({
  p,
  e,
  go,
  full = false,
  projectName,
  workerName,
  assignment,
  hideDetails = false,
}: {
  p: Project
  e: Log
  go: Go
  full?: boolean
  projectName?: React.ReactNode
  workerName?: string
  assignment?: string
  hideDetails?: boolean
}) {
  if (hideDetails) {
    const [category, Icon] = categories.get(e.kind) ?? ['Project activity', Activity]
    return (
      <button className="event-row feed-summary" onClick={() => go(destination(p, e), p)}>
        <span className="user-badge">
          <Icon size={14} aria-hidden="true" />
        </span>
        <div>{observation(p, e) ?? category}</div>
        <FeedTime at={e.at} />
      </button>
    )
  }
  return (
    <button className="event-row" onClick={() => go(destination(p, e), p)}>
      <Face p={p} id={e.worker} size={25} />
      <div>
        <div className="inline" style={full ? { flexWrap: 'wrap', rowGap: 2 } : undefined}>
          <strong style={full ? readable : undefined}>{workerName ?? label(p, e.worker)}</strong>
          {full && <small style={readable}>{projectName ?? p.name}</small>}
          <time title={new Date(e.at).toLocaleString()}>{elapsed(e.at)}</time>
        </div>
        <span>{e.text}</span>
        {assignment && <small style={readable}>{assignment}</small>}
        {e.detail && (
          <code title={e.detail}>{!full && e.kind === 'command' ? commandPreview(e.detail) : e.detail}</code>
        )}
      </div>
    </button>
  )
}
