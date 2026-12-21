import { useState } from 'react'
import { ChevronDown, ChevronRight, Copy, MessagesSquare } from 'lucide-react'
import { splitChats } from '../splitChatTarget'
import type { Project } from '../types'
import type { Go } from '../Work'
import { duplicateWork, type Match } from './workMatches'
import './duplicate-work.css'

type Props = { projects: Project[]; tags: Map<string, string>; go: Go }

function Comparison({ row, name, go }: { row: Match; name: string; go: Go }) {
  const { project, left, right, overlap } = row
  const chats = splitChats(project, left.owner, right.owner)
  return (
    <div className="ov-duplicate">
      <div className="ov-meta">
        <b>{overlap ? 'Shared checkout' : 'Same goal'}</b>
        <span className="ov-qualified">{name}</span>
        <button
          type="button"
          key={chats.split?.address}
          aria-label={['Split chats', name, left.owner.name, right.owner.name].join(' · ')}
          onClick={() => go(chats, project)}
        >
          <MessagesSquare size={14} aria-hidden /> Split chats
        </button>
      </div>
      {overlap && (
        <div className="ov-duplicate-path">
          Both tasks cover <code dir="ltr">{overlap.slice(0, 2).join(', ')}</code>
          {overlap.length > 2 && (
            <details>
              <summary>
                {overlap.length - 2} more {overlap.length === 3 ? 'path' : 'paths'}
              </summary>
              <code dir="ltr">{overlap.slice(2).join(', ')}</code>
            </details>
          )}
        </div>
      )}
      <div className="ov-duplicate-tasks">
        {[left, right].map(({ task, owner }) => {
          const status = task.status === 'working' ? 'Working' : 'Queued'
          return (
            <button
              key={task.id}
              type="button"
              aria-label={['Open task', name, owner.name, status, task.title].join(' · ')}
              onClick={() => go({ kind: 'task', id: task.id }, project)}
            >
              <span className="ov-detail ov-qualified">
                <bdi>{owner.name}</bdi> · {status}
              </span>
              <strong className="ov-clamp" title={task.title}>
                {task.title}
              </strong>
              <ChevronRight size={15} aria-hidden />
            </button>
          )
        })}
      </div>
    </div>
  )
}

export function DuplicateWork({ projects, tags, go }: Props) {
  const [expanded, setExpanded] = useState(false)
  const rows = duplicateWork(projects)
  if (!rows.length) return null
  const more = rows.length - 2
  return (
    <section className="ov-card ov-actions" aria-label="Possible duplicate work">
      <h2>
        <Copy size={17} aria-hidden /> Possible duplicate work <span>{rows.length}</span>
      </h2>
      {rows.slice(0, expanded ? undefined : 2).map((row) => {
        const { project, left, right } = row
        const name = [project.name, tags.get(project.id)].filter(Boolean).join(' · ')
        return (
          <Comparison
            key={JSON.stringify([project.id, left.task.id, right.task.id])}
            row={row}
            name={name}
            go={go}
          />
        )
      })}
      {more > 0 && (
        <button
          type="button"
          className="ov-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          <ChevronDown size={14} aria-hidden />
          {expanded ? 'Show less' : 'Show ' + more + (more === 1 ? ' more pair' : ' more pairs')}
        </button>
      )}
    </section>
  )
}
