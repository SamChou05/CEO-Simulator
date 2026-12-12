import { ChevronDown, ChevronRight, ListTree } from 'lucide-react'
import { statuses } from '../model'
import type { Panel } from '../types'
import { missionLabels, type Link } from './connections'
import { waitChain, type WaitSource } from './waitGraph'
import './wait-chain.css'

export function WaitChain({
  work,
  agent,
  links,
  visit,
}: {
  work: WaitSource
  agent: string
  links: Link[]
  visit: (panel: Panel) => void
}) {
  if (!links.some((link) => link.waits?.some((edge) => edge.from.worker === agent))) return null
  const { rows, count, cycle, ambiguous, limited } = waitChain(work, agent, links)
  const mission = missionLabels(work.project)
  const simple = rows.every((row, i) => !i || row.parent === i)
  const label =
    rows[0]?.task.status === 'waiting' || rows[1]?.relation === 'Shared files' ? 'Wait chain' : 'Task chain'
  const firstReview = rows.find((row) => row.review)
  const preview = ambiguous
    ? 'Some links unavailable'
    : simple && rows.length > 1
      ? rows.map((row) => row.name).join(' → ')
      : count + (count === 1 ? ' task' : ' tasks')
  return (
    <details className="office-wait-chain">
      <summary>
        <ListTree size={16} />
        <span>
          <strong>{label}</strong>
          <small>
            {preview}
            {!simple && firstReview && ' · ' + firstReview.name + ' needs you'}
          </small>
        </span>
        <ChevronDown size={15} />
      </summary>
      <p>Following visible prerequisites and delegated work.</p>
      {rows.map(({ task, name, review, depth, relation, parent, repeated }, i) => {
        const same = review?.panel.kind === 'task' && review.panel.id === task.id
        return (
          <div key={JSON.stringify([task.id, parent])} style={{ marginInlineStart: Math.min(depth, 3) * 9 }}>
            <button onClick={() => visit({ kind: 'task', id: task.id })}>
              <b>{i + 1}</b>
              <span>
                {parent && (
                  <small>
                    {relation === 'Shared files'
                      ? '#' + parent + ' waits for shared files'
                      : relation === 'Delegated work'
                        ? 'Delegated by #' + parent
                        : relation + ' for #' + parent}
                  </small>
                )}
                <strong>
                  {name} · {statuses[task.status]}
                </strong>
                <span>{task.title}</span>
                {mission(task.id) && <small>{mission(task.id)}</small>}
                {same && (
                  <small>
                    {review.label} · {review.hint}
                  </small>
                )}
                {!review && task.waitReason && <small>{task.waitReason}</small>}
                {repeated && <small>Also listed above</small>}
              </span>
              <ChevronRight size={14} />
            </button>
            {review && !same && (
              <button className="chain-review" key={review.panel.id} onClick={() => visit(review.panel)}>
                {review.label} · {review.hint}
              </button>
            )}
          </div>
        )
      })}
      {cycle && <p>Stopped at a circular dependency.</p>}
      {ambiguous && <p>Some links could not be verified.</p>}
      {limited && <p>Long chain shortened. Open a task to continue.</p>}
    </details>
  )
}
