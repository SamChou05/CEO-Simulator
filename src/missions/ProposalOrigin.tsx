import type { DetailProps, Task } from '../types'
import { by } from '../model'

type Props = Pick<DetailProps, 'p' | 'open'> & { task?: Task; edited?: boolean; draft?: boolean }

export default function ProposalOrigin({ p, open, task, edited, draft }: Props) {
  const owner = by(p, task?.worker)
  return (
    <div className="ms-origin ms-row ms-wrap">
      <div className="ms-fill">
        <strong>Lead proposal</strong>
        {owner && <span> · {owner.name}</span>}
        <p className="ms-truncate ms-muted" title={task?.title}>
          {task?.title || 'Planning task unavailable'}
        </p>
      </div>
      <span className="ms-muted">
        {draft
          ? 'Separate draft'
          : edited
            ? 'Edited before launch'
            : edited === false
              ? 'Launched as proposed'
              : ''}
      </span>
      {task && (
        <button className="ms-link" onClick={() => open({ kind: 'task', id: task.id })}>
          Open planning task
        </button>
      )}
    </div>
  )
}
