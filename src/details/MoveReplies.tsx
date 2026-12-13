import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { accountId } from '../../server/accounts/routing.mjs'
import { agentLabels } from '../agentLabel'
import { attemptReceipts } from '../deferredAttachments'
import { unique } from '../records'
import type { Message, Project, Task, Worker } from '../types'
import { attemptReplies } from './attemptReplies'
import { usePanel } from './context'
import { answerSources } from './peerAnswerSource'

// The issue records Reply only. The reply's own receipt proves which run
// received it, independently of the run that first asked the question.
function receivedReplies(p: Project, task: Task, to: Worker) {
  const candidates = p.issues.filter(
    (i) => i.task === task.id && i.worker !== to.id && i.peerReply?.decision === null,
  )
  if (!candidates.length) return []
  const answers = answerSources(p)
  const recipients = new Map<Message, Worker>()
  for (const issue of candidates) {
    const { proof, outcome } = answers.peer(issue)
    if (outcome !== 'reply' || proof?.task !== task || !proof.reply) continue
    const { asker } = proof
    // Native IDs are only unique inside one account.
    if (asker.codex && asker.codex === to.codex && accountId(asker) === accountId(to)) continue
    recipients.set(proof.reply, asker)
  }
  if (!recipients.size) return []
  const runs = attemptReplies(p, task, attemptReceipts(p))
  const replies = []
  for (const [index, attempt] of (task.attempts ?? []).entries()) {
    for (const { message } of runs.get(attempt) ?? []) {
      const recipient = recipients.get(message)
      if (recipient) replies.push({ id: message.id, attempt: attempt.id, number: index + 1, recipient })
    }
  }
  return replies
}

export function MoveReplies({ task, from, to }: { task: Task; from: Worker; to: Worker }) {
  const { p, snapshot } = usePanel()
  const project = snapshot && unique(snapshot.projects, p.id)
  const replies = useMemo(() => {
    if (
      project !== p ||
      task.worker !== from.id ||
      from.id === to.id ||
      unique(p.workers, from.id) !== from ||
      unique(p.workers, to.id) !== to
    )
      return []
    return receivedReplies(p, task, to)
  }, [project, p, task, from, to])
  if (!replies.length) return null
  return <ReviewAnswers key={JSON.stringify([p.id, task.id, to.id])} replies={replies} to={to} />
}

function ReviewAnswers({ replies, to }: { replies: ReturnType<typeof receivedReplies>; to: Worker }) {
  const { p, open } = usePanel()
  const [limit, setLimit] = useState(5)
  const first = useRef<HTMLButtonElement>(null)
  const hidden = Math.max(0, replies.length - limit)
  const expanding = useRef(false)
  useLayoutEffect(() => {
    if (expanding.current) first.current?.focus()
    expanding.current = false
  }, [limit])
  const names = agentLabels(p.workers)
  const name = (worker: Worker) => names.get(worker.id) ?? worker.name
  return (
    <div className="rd-stack rd-tight" role="group" aria-label="Reply-only answers">
      <p>
        Relay won’t forward{' '}
        {replies.length === 1 ? 'this reply-only answer' : 'these ' + replies.length + ' reply-only answers'}{' '}
        to <bdi>{name(to)}</bdi>. Include any details the new agent needs.
      </p>
      {hidden > 0 && (
        <button
          type="button"
          className="rd-link"
          onClick={() => {
            expanding.current = true
            setLimit((value) => value + 20)
          }}
        >
          Show more answers ({hidden} earlier)
        </button>
      )}
      {replies.slice(hidden).map((reply, index) => (
        <button
          type="button"
          className="rd-link"
          ref={index === 0 ? first : undefined}
          key={JSON.stringify([reply.id, reply.attempt])}
          onClick={() => open({ kind: 'message', id: reply.id, returnToMove: true })}
        >
          <span>
            {replies.length > 1 && hidden + index + 1 + '. '}Review your answer to{' '}
            <bdi>{name(reply.recipient)}</bdi> · Run {reply.number}
          </span>
        </button>
      ))}
    </div>
  )
}
