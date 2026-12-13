import { answerIdentity, type LocalAnswer } from './usePeerAnswerCheck'
import { Inbox } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { agentLabel } from '../agentLabel'
import { messageLinks } from '../messageExchange'
import { deliveryLabel } from '../messageDelivery'
import { unique } from '../records'
import { AttemptHistory } from '../TaskEvidence'
import type { Issue, Project, Worker } from '../types'
import { OpenWorker } from './AgentRows'
import { usePanel } from './context'
import { textAt } from './decisionHistory'
import { TaskRow } from './TaskRows'
import { date } from './format'
import { Block, Head } from './Panel'

// A peer decision has one immutable issue and local user chat source.
// The current brief text may have been revised or withdrawn since then.
function decision(p: Project, i: Issue, asker: Worker) {
  const matches = p.notes.filter((n) => n.issue === i.id)
  const [note] = matches
  if (
    matches.length !== 1 ||
    !identifier(note.id) ||
    unique(p.notes, note.id) !== note ||
    note.decision !== true ||
    note.worker !== asker.id ||
    note.sources ||
    !identifier(note.source)
  )
    return
  const source = unique(asker.chat, note.source)
  const version = note.revision ?? 1
  // recordAnswer saves the escalation title (sometimes shortened) and answer
  // together. An edit or withdrawal moves this original text into history.
  if (
    source?.role !== 'user' ||
    source.text !== i.closed ||
    textAt(note, 1) !== i.title + ' ' + i.closed ||
    (note.history?.length ?? 0) !== version - 1
  )
    return
  return { id: note.id, version, withdrawn: note.withdrawn }
}

// Historical exchanges may outlive a worker's name, archive or assignment.
// Use the receipt's pair, never an escalation reason or the current task owner.
function exchange(p: Project, i: Issue) {
  const q = unique(p.messages, i.message)
  if (
    !q ||
    !identifier(q.id) ||
    q.kind !== 'question' ||
    typeof q.text !== 'string' ||
    !q.text.trim() ||
    q.replyTo ||
    q.from !== i.worker ||
    q.task !== i.task ||
    q.to === q.from ||
    !identifier(q.from) ||
    !identifier(q.to)
  )
    return
  const asker = unique(p.workers, q.from)
  const specialist = unique(p.workers, q.to)
  if (!asker || !specialist) return
  if (
    p.issues.some(
      (other) =>
        other !== i && other.message === q.id && 'peerQuestion' in other && other.peerQuestion === true,
    )
  )
    return
  const task = unique(p.tasks, q.task)
  if (q.task != null && (!identifier(q.task) || !task)) return
  const source = { q, asker, specialist, task, reply: undefined, status: undefined }
  if (q.dismissed && q.state !== 'acted') return source
  if (q.state !== 'acted' || q.result !== i.closed || q.dismissed) return
  const links = messageLinks(p)(q)
  const reply = links?.reply
  if (!reply) {
    if (!p.messages.some((m) => m.replyTo === q.id)) return source
    return
  }
  if (
    !identifier(reply.id) ||
    reply.resume !== q.task ||
    reply.text !== i.closed ||
    (reply.createdByUser !== undefined &&
      q.actedByUser !== undefined &&
      reply.createdByUser !== q.actedByUser) ||
    !['sent', 'received', 'acted'].includes(reply.state)
  )
    return
  return { ...source, reply, status: links.paused ? 'Queue paused' : deliveryLabel(reply, links.replyHold) }
}

export function PeerAnswerReceipt({ issue: i, local }: { issue: Issue; local?: LocalAnswer }) {
  const { p, open } = usePanel()
  if (!identifier(i.id) || unique(p.issues, i.id) !== i)
    return (
      <Head
        icon={<Inbox size={18} />}
        title="Question unavailable"
        detail="The saved question ID is ambiguous."
      />
    )
  const proof = exchange(p, i)
  const owner = proof?.task && unique(p.workers, proof.task.worker)
  const reply = proof?.reply
  const user =
    proof?.q.state === 'acted' && proof.q.actedByUser === true && (!reply || reply.createdByUser === true)
  const agent = reply?.createdByUser === false && proof?.q.actedByUser === false
  const note = user && proof ? decision(p, i, proof.asker) : undefined
  const label = user
    ? 'You recorded this answer'
    : agent && proof
      ? 'Reply from ' + agentLabel(p.workers, proof.specialist)
      : reply
        ? 'Recorded answer'
        : 'Recorded outcome'
  return (
    <>
      <Head icon={<Inbox size={18} />} title="Resolved" detail={p.name + ' · ' + date(i.at)} />
      <div className="rd-body rd-issue">
        <h3 className="rd-title">{proof?.q.text ?? i.title}</h3>
        {proof && (
          <div className="rd-stack rd-tight" role="group" aria-label="Peer question">
            <div className="rd-inline rd-wrap permission-agent">
              Asked by <OpenWorker id={proof.asker.id} />
            </div>
            <div className="rd-inline rd-wrap permission-agent">
              Sent to <OpenWorker id={proof.specialist.id} />
            </div>
          </div>
        )}
        <div className="rd-box rd-stack rd-tight">
          <Block label={label} text={i.closed!} />
          {proof?.status && <span className="rd-muted">Reply · {proof.status}</span>}
          {proof && !reply && !proof.q.dismissed && (
            <span className="rd-muted">Reply receipt unavailable.</span>
          )}
          {proof?.q.dismissed && (
            <span className="rd-muted">Question dismissed. {proof.q.dismissReason}</span>
          )}
          {!proof && <span className="rd-muted">The linked exchange could not be verified.</span>}
          {proof && (
            <div className="rd-inline rd-wrap">
              <button
                key={proof.q.id}
                type="button"
                className="rd-btn"
                onClick={() => open({ kind: 'message', id: proof.q.id })}
              >
                Review message
              </button>
              {reply && (
                <button
                  key={reply.id}
                  type="button"
                  className="rd-btn"
                  onClick={() => open({ kind: 'message', id: reply.id })}
                >
                  View reply
                </button>
              )}
            </div>
          )}
        </div>
        {proof &&
          local &&
          local.key === answerIdentity(p.id, i, proof.q) &&
          local.text.trim() !== i.closed && (
            <label className="rd-field">
              Unsent draft · Copy before closing
              <textarea readOnly rows={3} value={local.text} />
            </label>
          )}
        {note ? (
          <div className="rd-inline rd-wrap">
            <span className="rd-muted">
              Project decision · {note.withdrawn ? 'Withdrawn · ' : note.version > 1 ? 'Revised · ' : ''}v
              {note.version}
            </span>
            <button
              key={note.id}
              type="button"
              className="rd-link"
              onClick={() => open({ kind: 'brief', id: note.id })}
            >
              View decision
            </button>
          </div>
        ) : (
          user && <span className="rd-muted">No verified link to a project decision.</span>
        )}
        {proof?.task && owner && (
          <>
            <div className="rd-stack rd-tight">
              <span className="rd-name">Current work · {agentLabel(p.workers, owner)}</span>
              <TaskRow task={proof.task} />
            </div>
            <AttemptHistory p={p} open={open} attempts={proof.task.attempts} />
          </>
        )}
      </div>
    </>
  )
}
