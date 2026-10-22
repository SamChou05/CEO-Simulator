import { useId, useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { messagePairs } from '../../server/message-pairs.mjs'
import { validDeferredId } from '../../server/deferred-messages.mjs'
import { queueHints, taskQueueReview } from '../taskQueue.mjs'
import { unique, uniqueById } from '../records'
import type { Message, Project, Task, Worker } from '../types'
import { usePanel } from './context'
import { answerSources } from './peerAnswerSource'
import { date, kinds } from './format'

const pageSize = 5

function queuePreview(p: Project, worker: Worker) {
  const queue = worker.resumeQueue
  if (!queue || !worker.queuePaused) return null
  const { tasks, messages, deferred, next = [] } = queue
  if (![tasks, messages, deferred, next].every(Array.isArray)) return null
  const total = tasks.length + messages.length + deferred.length

  // Use the server's delivery order. An older message may still be held.
  const workers = new Map(uniqueById(p.workers).map((w) => [w.id, w]))
  if (workers.get(worker.id)?.resumeQueue !== queue) return null
  const receipts = new Map(uniqueById(p.messages).map((m) => [m.id, m]))
  const assignments = new Map(uniqueById(p.tasks).map((t) => [t.id, t]))
  const immediate = new Set(messages)
  const batch = new Set(next)
  const incoming = [...messages, ...deferred]
  if (
    (queue.next !== undefined && (!next.length || !!worker.run)) ||
    new Set(incoming).size !== incoming.length ||
    new Set(tasks).size !== tasks.length ||
    batch.size !== next.length ||
    next.some((id) => !immediate.has(id)) ||
    (next.length > 1 &&
      next.some((id) => {
        const reply = receipts.get(id)
        return !reply?.replyTo || !reply.resume || reply.resume !== receipts.get(next[0])?.resume
      })) ||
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
    return null
  return {
    workers,
    assignments,
    receipts,
    tasks,
    messages,
    deferred,
    batch,
    incoming,
    total,
    hints: queueHints(p.tasks),
  }
}

type Preview = NonNullable<ReturnType<typeof queuePreview>>

export function ResumeQueue({ worker, message }: { worker: Worker; message: Message }) {
  const { p } = usePanel()
  if (!worker.resumeQueue) return null
  const preview = queuePreview(p, worker)
  if (!preview || !preview.messages.includes(message.id) || preview.receipts.get(message.id) !== message)
    return <span>Queue details are unavailable. Check the agent’s thread.</span>
  return <QueueList worker={worker} message={message} preview={preview} />
}

// Check every queued reply, including later pages, against one shared index.
// A matching message alone cannot prove that its answer became a decision.
function changedAnswers(project: Project | undefined, { messages, receipts }: Preview) {
  const labels = new Map<string, string>()
  if (!project || !messages.some((id) => receipts.get(id)?.replyTo)) return { labels, withdrawn: 0 }
  let withdrawn = 0
  const sources = answerSources(project)
  for (const id of messages) {
    const reply = receipts.get(id)
    const note = reply && sources.changed(reply)
    if (!note) continue
    if (note.withdrawn) withdrawn++
    labels.set(id, (note.withdrawn ? 'Decision withdrawn' : 'Decision revised') + ' · v' + note.version)
  }
  return { labels, withdrawn }
}

function QueueList({ worker, message, preview }: { worker: Worker; message?: Message; preview: Preview }) {
  const { open, busy, panel, p, snapshot } = usePanel()
  const [limit, setLimit] = useState(pageSize)
  // The receipt may supply a copy with disambiguated worker names.
  const project = snapshot ? unique(snapshot.projects, p.id) : p
  const { labels: changed, withdrawn } = useMemo(() => changedAnswers(project, preview), [project, preview])
  const { workers, assignments, receipts, tasks, messages, deferred, batch, incoming, total } = preview
  const revised = changed.size - withdrawn
  const history = changed.size > 0 && (
    <span role="status">
      <strong>{changed.size === 1 ? '1 historical reply' : changed.size + ' historical replies'}</strong>
      {revised > 0 && ' · ' + revised + (revised === 1 ? ' revised decision' : ' revised decisions')}
      {withdrawn > 0 &&
        ' · ' + withdrawn + (withdrawn === 1 ? ' withdrawn decision' : ' withdrawn decisions')}
      . Original text stays on record.
    </span>
  )
  if (total <= 1) return history
  const counts = [
    messages.length && messages.length + (messages.length === 1 ? ' message' : ' messages'),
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
          messages.length > 0 && 'The active turn may receive incoming messages. '
        ) : (
          <>
            {batch.size > 0 &&
              (message
                ? !batch.has(message.id) && 'Another message may arrive first. '
                : 'A message may be delivered first. ')}
            {batch.size > 1 &&
              batch.size +
                ' replies may arrive together' +
                (message && batch.has(message.id) ? ', including this one. ' : '. ')}
          </>
        )}
        {deferred.length > 0 && 'Deferred findings may attach to an eligible assignment. '}
        {message && 'Other checks still apply.'}
      </div>
      {history}
      <details className="rd-deps">
        <summary>
          Review queue <ChevronRight size={14} />
        </summary>
        <div className="rd-stack rd-tight">
          {incoming.slice(0, limit).map((id, index) => {
            const m = receipts.get(id)!
            const from = m.from ? workers.get(m.from)?.name || m.from : 'You'
            const kind = changed.has(id)
              ? 'Historical reply'
              : m.replyTo
                ? 'Reply'
                : kinds[m.kind] || 'Message'
            const tag = m.defer ? 'Deferred' : !worker.run && batch.has(id) ? 'May arrive next' : ''
            const description = [
              tag,
              kind + ' from ' + (m.createdByUser && m.from ? 'You for ' : '') + from,
              date(m.at),
              changed.get(id),
            ]
              .filter(Boolean)
              .join(' · ')
            if (panel.kind === 'message' && id === panel.id)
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
          {tasks.slice(0, Math.max(0, limit - incoming.length)).map((id) => {
            const task = assignments.get(id)!
            const hint = preview.hints.get(task)
            if (panel.kind === 'task' && id === panel.id)
              return (
                <span className="rd-muted" key={id}>
                  This task · {hint || task.status}
                </span>
              )
            return (
              <button
                type="button"
                className="rd-link"
                disabled={busy}
                key={id}
                onClick={() => open({ kind: 'task', id })}
              >
                <span className="rd-fill">
                  Open task · {hint || task.status}
                  <span className="rd-ellipsis">{task.title}</span>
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

// A valid link to one item isn't sufficient for a whole-queue action.
// Check the projected lists against this snapshot, without predicting dispatch.
function completeQueue(p: Project, worker: Worker, preview: Preview) {
  const tasks = p.tasks.filter(
    (t) => t.worker === worker.id && (t.status === 'queued' || t.status === 'waiting'),
  )
  if (tasks.length !== preview.tasks.length || tasks.some((t, i) => t.id !== preview.tasks[i])) return false
  const messages = p.messages
    .filter(
      (m) =>
        m.to === worker.id &&
        m.state === 'sent' &&
        !m.attempt &&
        !m.dismissed &&
        !m.failed &&
        m.withdrawnAt == null,
    )
    .reverse()
  if (messages.length !== preview.incoming.length) return false
  let immediate = 0,
    deferred = 0
  let pair
  for (const m of messages) {
    if (m.id !== (m.defer ? preview.deferred[deferred++] : preview.messages[immediate++])) return false
    if (m.from != null && (!identifier(m.from) || !preview.workers.has(m.from))) return false
    if (m.replyTo != null || m.resume != null) {
      pair ??= messagePairs(p)
      const links = pair(m)
      if (
        !identifier(m.replyTo) ||
        links?.reply !== m ||
        links.question?.task !== m.resume ||
        (m.resume != null && (!identifier(m.resume) || links.request?.worker !== worker.id))
      )
        return false
    }
  }
  return true
}

export function TaskQueuePause({ worker, task }: { worker: Worker; task: Task }) {
  const { p, open, run, busy, foreground, panel } = usePanel()
  const notice = useId()
  const [saved, setSaved] = useState<string>()
  if (!identifier(worker.id) || unique(p.workers, worker.id) !== worker) return null
  const version = taskQueueReview(p, worker, task)
  const preview =
    panel.kind === 'task' && panel.id === task.id && foreground !== false && version
      ? queuePreview(p, worker)
      : null
  // A successful save can precede the next snapshot. Queue contents can
  // change meanwhile, so acknowledge the pause revision, not just this task.
  const pause = JSON.stringify([p.id, worker.id, worker.queueRevision ?? 0])
  const acknowledged = saved === pause
  const safe =
    preview &&
    preview.assignments.get(task.id) === task &&
    preview.tasks.includes(task.id) &&
    completeQueue(p, worker, preview)
  return (
    <div className="rd-box rd-callout rd-tight">
      <span id={notice} role="status">
        {acknowledged ? (
          'Resume saved. Waiting for an updated queue.'
        ) : (
          <>
            <strong>{worker.name}’s queue is paused.</strong>{' '}
            {safe &&
              'Resuming the entire agent queue may start other tasks or messages first. Existing checks and holds still apply. '}
            {p.paused && (safe ? 'The project queue will stay paused.' : 'The project queue is also paused.')}
          </>
        )}
      </span>
      {safe && !acknowledged && <QueueList worker={worker} preview={preview} />}
      <div className="rd-inline rd-wrap">
        {safe && !acknowledged && (
          <button
            type="button"
            key={JSON.stringify([pause, task.id, version])}
            className="rd-btn"
            disabled={busy}
            aria-describedby={notice}
            onClick={() =>
              run('resumeTaskQueue', { worker: worker.id, id: task.id, expectedVersion: version }, () =>
                setSaved(pause),
              )
            }
          >
            Resume agent queue
          </button>
        )}
        <button type="button" className="rd-link" onClick={() => open({ kind: 'thread', id: worker.id })}>
          Open thread <ChevronRight size={13} />
        </button>
      </div>
    </div>
  )
}
