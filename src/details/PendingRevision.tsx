import { useState } from 'react'
import { Pencil } from 'lucide-react'
import { pendingRevision } from '../../server/revision-input.mjs'
import { unique } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'
import { Block } from './Panel'

export function PendingRevision({ task }: { task: Task }) {
  const { p, open, panel, busy } = usePanel()
  const [expanded, setExpanded] = useState(false)
  const feedback = pendingRevision(p, task)
  if (!feedback || unique(p.tasks, task.id) !== task) return null
  const long = feedback.length > 320 || feedback.split('\n', 6).length > 5
  const preview =
    long && !expanded ? feedback.slice(0, 320).split('\n', 5).join('\n').trimEnd() + '…' : feedback
  return (
    <section className="rd-box" aria-label="Pending revision">
      <Block label="Pending revision" text={preview} />
      {long && (
        <button
          type="button"
          className="rd-link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? 'Show less' : 'Show full feedback'}
        </button>
      )}
      <div className="rd-inline rd-space rd-wrap">
        <span className="rd-muted">Included after the goal on the next assignment turn.</span>
        {panel.kind === 'issue' && (
          <button
            type="button"
            className="rd-link"
            disabled={busy}
            onClick={() => open({ kind: 'task', id: task.id, tab: 'edit' })}
          >
            <Pencil size={13} aria-hidden /> Edit revision
          </button>
        )}
      </div>
    </section>
  )
}
