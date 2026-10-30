import { developerQuestion } from '../peerLabels'
import { answerIdentity, type LocalAnswer } from './usePeerAnswerCheck'
import { Inbox } from 'lucide-react'
import { identifier } from '../../server/attempt-evidence.mjs'
import { agentLabel } from '../agentLabel'
import { answerSources, answerStatus } from './peerAnswerSource'
import { AttemptHistory } from '../TaskEvidence'
import { unique } from '../records'
import type { Issue, Message } from '../types'
import { OpenWorker } from './AgentRows'
import { usePanel } from './context'
import { AssignmentIdentity } from './AssignmentIdentity'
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
  const source = sources.peer(i)
  const { proof, user } = source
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
              {developerQuestion(proof.q) ? 'You asked on behalf of' : 'Asked by'}{' '}
              <OpenWorker id={proof.asker.id} />
            </div>
            <div className="rd-inline rd-wrap permission-agent">
              Sent to <OpenWorker id={proof.specialist.id} />
            </div>
          </div>
        )}
        <div className="rd-box rd-stack rd-tight">
          <Block label={label} text={i.closed!} />
          {reply && <span className="rd-muted">Reply · {answerStatus(p, reply)}</span>}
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
        <DecisionOutcome source={source} />
        {proof?.task && owner && (
          <>
            <div className="rd-stack rd-tight">
              <span className="rd-name">Current work · {agentLabel(p.workers, owner)}</span>
              <AssignmentIdentity task={proof.task} />
              <TaskRow task={proof.task} />
            </div>
            <AttemptHistory p={p} open={open} attempts={proof.task.attempts} />
          </>
        )}
      </div>
    </>
  )
}

type Source = ReturnType<ReturnType<typeof answerSources>['peer']>

function DecisionOutcome({ source }: { source: Source }) {
  const { p, snapshot, open } = usePanel()
  const { outcome, note, user } = source
  if (outcome === 'unconfirmed' || (outcome && snapshot && unique(snapshot.projects, p.id) !== p))
    return <span className="rd-muted">Project decision status unconfirmed.</span>
  if (outcome === 'reply')
    return <span className="rd-muted">Reply only · No decision was added to the project brief.</span>
  if (!note) return user ? <span className="rd-muted">No verified link to a project decision.</span> : null
  return (
    <div className="rd-inline rd-wrap">
      <span className="rd-muted">
        {outcome === 'shared' ? 'Shared as a project decision · v1' : 'Project decision'}
        {note.version > 1
          ? ' · ' + (note.withdrawn ? 'Withdrawn' : 'Revised') + ' · v' + note.version
          : !outcome && ' · v1'}
      </span>
      <button
        key={JSON.stringify([p.id, note.id, note.version])}
        type="button"
        className="rd-link"
        onClick={() => open({ kind: 'brief', id: note.id })}
      >
        View decision
      </button>
    </div>
  )
}

// The question and its return can also be opened outside the Inbox.
export function MessageAnswerOutcome({ question }: { question: Message }) {
  const { p } = usePanel()
  const issue = p.issues.find(
    (i) =>
      i.message === question.id &&
      i.closed &&
      'peerQuestion' in i &&
      i.peerQuestion === true &&
      Object.hasOwn(i, 'peerReply'),
  )
  if (!issue) return null
  return <DecisionOutcome source={answerSources(p).peer(issue)} />
}
