import { answerIdentity, type LocalAnswer } from './usePeerAnswerCheck'
import { Inbox } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { agentLabel } from '../agentLabel'
import { answerSources } from './peerAnswerSource'
import { AttemptHistory } from '../TaskEvidence'
import type { Issue } from '../types'
import { OpenWorker } from './AgentRows'
import { usePanel } from './context'
import { TaskRow } from './TaskRows'
import { date } from './format'
import { Block, Head } from './Panel'

export function PeerAnswerReceipt({ issue: i, local }: { issue: Issue; local?: LocalAnswer }) {
  const { p, open } = usePanel()
  const sources = answerSources(p)
  if (!identifier(i.id) || sources.issues.get(i.id) !== i)
    return (
      <Head
        icon={<Inbox size={18} />}
        title="Question unavailable"
        detail="The saved question ID is ambiguous."
      />
    )
  const { proof, user, note } = sources.peer(i)
  const owner = proof?.task && sources.workers.get(proof.task.worker)
  const reply = proof?.reply
  const agent = reply?.createdByUser === false && proof?.q.actedByUser === false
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
