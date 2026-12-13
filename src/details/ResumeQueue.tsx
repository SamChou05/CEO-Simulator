import { useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { validDeferredId } from '../../server/deferred-messages.mjs'
import { uniqueById } from '../records'
import type { Message, Worker } from '../types'
import { usePanel } from './context'
import { date, kinds } from './format'

const pageSize = 5

export function ResumeQueue({ worker, message }: { worker: Worker; message: Message }) {
  const { p, open, busy, panel } = usePanel()
  const [limit, setLimit] = useState(pageSize)
  const queue = worker.resumeQueue
  if (!queue || !worker.queuePaused) return null
  const { tasks, messages, deferred, next = [] } = queue
  if (![tasks, messages, deferred, next].every(Array.isArray)) return null
  const total = tasks.length + messages.length + deferred.length
  if (total <= 1) return null

  // Use the server's delivery order. An older message may still be held.
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  if (workers.get(worker.id)?.resumeQueue !== queue) return null
  const receipts = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  const assignments = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const immediate = new Set(messages)
  const batch = new Set(next)
  const incoming = [...messages, ...deferred]
  if (
    !immediate.has(message.id) ||
    receipts.get(message.id) !== message ||
    new Set(incoming).size !== incoming.length ||
    new Set(tasks).size !== tasks.length ||
    batch.size !== next.length ||
    next.some((id) => !immediate.has(id)) ||
    tasks.some((id) => {
      const t = assignments.get(id)
      return !identifier(id) || t?.worker !== worker.id || !['queued', 'waiting'].includes(t.status)
    }) ||
    incoming.some((id, index) => {
      const m = receipts.get(id)
      return (
        !identifier(id) ||
        m?.to !== worker.id ||
        m.state !== 'sent' ||
        m.attempt ||
        m.dismissed ||
        m.failed ||
        m.withdrawnAt != null ||
        Boolean(m.defer) !== index >= messages.length ||
        (m.defer && !validDeferredId(id))
      )
    })
  )
    return <span>Queue details are unavailable. Check the agent’s thread.</span>

  const counts = [
    messages.length + (messages.length === 1 ? ' message' : ' messages'),
    tasks.length && tasks.length + (tasks.length === 1 ? ' task' : ' tasks'),
    deferred.length && deferred.length + ' deferred',
  ]
    .filter(Boolean)
    .join(' · ')
  return (
    <div className="rd-stack rd-tight">
      <div>
        <strong>{counts}</strong>{' '}
        {worker.run ? (
          'The active turn may receive incoming messages. '
        ) : (
          <>
            {batch.size > 0 && !batch.has(message.id) && 'Another message may arrive first. '}
            {batch.size > 1 &&
              batch.size +
                ' replies may arrive together' +
                (batch.has(message.id) ? ', including this one. ' : '. ')}
          </>
        )}
        {deferred.length > 0 && 'Deferred findings may attach to an eligible assignment. '}
        Other checks still apply.
      </div>
      <details className="rd-deps">
        <summary>
          Review queue <ChevronRight size={14} />
        </summary>
        <div className="rd-stack rd-tight">
          {incoming.slice(0, limit).map((id, index) => {
            const m = receipts.get(id)!
            const from = m.from ? workers.get(m.from)?.name || m.from : 'You'
            const kind = m.replyTo ? 'Reply' : kinds[m.kind] || 'Message'
            const tag = m.defer ? 'Deferred' : !worker.run && batch.has(id) ? 'May arrive next' : ''
            const description = [
              tag,
              kind + ' from ' + (m.createdByUser && m.from ? 'You for ' : '') + from,
              date(m.at),
            ]
              .filter(Boolean)
              .join(' · ')
            if (id === panel.id)
              return (
                <span className="rd-muted" key={id}>
                  This receipt · {description}
                </span>
              )
            return (
              <button
                type="button"
                className="rd-link"
                disabled={busy}
                key={id}
                onClick={() => open({ kind: 'message', id })}
              >
                <span className="rd-fill">
                  Open receipt {index + 1} · {description}
                </span>
              </button>
            )
          })}
          {tasks.slice(0, Math.max(0, limit - incoming.length)).map((id, index) => {
            const task = assignments.get(id)!
            return (
              <button
                type="button"
                className="rd-link"
                disabled={busy}
                key={id}
                onClick={() => open({ kind: 'task', id })}
              >
                <span className="rd-fill rd-ellipsis">
                  Open task {index + 1} · {task.status} · {task.title}
                </span>
              </button>
            )
          })}
          {total > limit && (
            <button type="button" className="rd-btn rd-mini" onClick={() => setLimit((n) => n + pageSize)}>
              Show more ({total - limit} remaining)
            </button>
          )}
        </div>
      </details>
    </div>
  )
}
