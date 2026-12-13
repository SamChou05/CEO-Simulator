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
  const recipients = new Map<Message, { recipient: Worker; question: string; issue: string }>()
  for (const issue of candidates) {
    const { proof, outcome } = answers.peer(issue)
    if (outcome !== 'reply' || proof?.task !== task || !proof.reply) continue
    const { asker } = proof
    // Native IDs are only unique inside one account.
    if (asker.codex && asker.codex === to.codex && accountId(asker) === accountId(to)) continue
    recipients.set(proof.reply, { recipient: asker, question: proof.q.text, issue: issue.id })
  }
  if (!recipients.size) return []
  const runs = attemptReplies(p, task, attemptReceipts(p))
  const replies = []
  for (const [index, attempt] of (task.attempts ?? []).entries()) {
    for (const { message } of runs.get(attempt) ?? []) {
      const source = recipients.get(message)
      if (!source) continue
      const { recipient, question, issue } = source
      // A changed answer must close the inspector, even when an ID is reused.
      replies.push({
        id: message.id,
        number: index + 1,
        recipient,
        question,
        text: message.text,
        get key() {
          return JSON.stringify([
            issue,
            question,
            attempt.id,
            attempt.turn,
            accountId(attempt),
            message.id,
            message.replyTo,
            message.from,
            message.to,
            message.at,
            message.receivedAt,
            message.text,
          ])
        },
      })
    }
  }
  return replies
}

export function useMoveReplies(task: Task, to?: Worker) {
  const { p, snapshot } = usePanel()
  const project = snapshot && unique(snapshot.projects, p.id)
  return useMemo(() => {
    if (
      !to ||
      project !== p ||
      task.worker === to.id ||
      !unique(p.workers, task.worker) ||
      unique(p.workers, to.id) !== to
    )
      return []
    return receivedReplies(p, task, to)
  }, [project, p, task, to])
}

type Copies = {
  remaining: string
  copied: string[]
  limit: number
  disabled: boolean
  append: (value: string, key: string) => void
}
type Replies = ReturnType<typeof useMoveReplies>

function InspectAnswer({ reply, label, copy }: { reply: Replies[number]; label: string; copy: Copies }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="rd-continuation-preview" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        Preview for Remaining work · <bdi>{label}</bdi>
      </summary>
      {open && <InsertAnswer reply={reply} copy={copy} />}
    </details>
  )
}

function InsertAnswer({ reply, copy }: { reply: Replies[number]; copy: Copies }) {
  const text = reply.text.replace(/\r\n?/g, '\n')
  const next = copy.remaining ? copy.remaining + '\n\n' + text : text
  const present = ('\n' + copy.remaining.trim() + '\n').includes('\n' + text.trim() + '\n')
  const problem = present
    ? 'Already in Remaining work. Edit the note directly.'
    : copy.remaining.trim() && copy.copied.includes(reply.key)
      ? 'Already inserted. Edit the note directly.'
      : /[\0\uD800-\uDFFF]/u.test(text)
        ? 'This answer can’t be inserted as plain text.'
        : next.length > copy.limit
          ? 'This answer won’t fit in Remaining work. Include only the details you need by hand.'
          : undefined
  return (
    <div className="rd-stack rd-tight">
      <span className="rd-muted">Original question</span>
      <div className="rd-copy" tabIndex={0}>
        {reply.question}
      </div>
      <strong>Your answer</strong>
      <div className="rd-copy" tabIndex={0}>
        {text}
      </div>
      {problem ? (
        <p className="rd-muted">{problem}</p>
      ) : (
        <button
          type="button"
          className="rd-btn rd-mini"
          disabled={copy.disabled}
          onClick={() => copy.append(next, reply.key)}
        >
          Insert in Remaining work
        </button>
      )}
    </div>
  )
}

type Props = { replies: Replies; to: Worker; copy?: Copies }

export function MoveReplies(props: Props) {
  const { p } = usePanel()
  if (!props.replies.length) return null
  return <ReviewAnswers key={JSON.stringify([p.id, props.to.id])} {...props} />
}

function ReviewAnswers({ replies, to, copy }: Props) {
  const { open, p } = usePanel()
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
        to <bdi>{name(to)}</bdi>
        {copy && ' automatically'}.{' '}
        {copy
          ? 'You can add the text to your editable note for this move.'
          : 'Include any details the new agent needs.'}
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
      {replies.slice(hidden).map((reply, index) => {
        const number = replies.length > 1 ? hidden + index + 1 + '. ' : ''
        const label = name(reply.recipient) + ' · Run ' + reply.number
        return (
          <div className="rd-stack rd-tight" key={reply.key}>
            <button
              type="button"
              className="rd-link"
              ref={index === 0 ? first : undefined}
              onClick={() => open({ kind: 'message', id: reply.id, returnToMove: true })}
            >
              <span>
                {number}Review your answer to <bdi>{label}</bdi>
              </span>
            </button>
            {copy && <InspectAnswer reply={reply} label={number + label} copy={copy} />}
          </div>
        )
      })}
    </div>
  )
}
