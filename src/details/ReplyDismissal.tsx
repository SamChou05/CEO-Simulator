import { useState } from 'react'
import { messagePairs } from '../../server/message-pairs.mjs'
import { moveSourceAttempt } from '../../server/move-source.mjs'
import { unique } from '../records'
import type { Task } from '../types'
import { usePanel } from './context'
import { agentName } from './moveEndpoint'
import type { Destination } from './MoveReview'

function ReplyPreview({ name, text }: { name: string; text: string }) {
  const [preview, setPreview] = useState<string>()
  if (preview !== undefined && preview !== text) setPreview(undefined)
  return (
    <details
      className="rd-continuation-preview"
      onToggle={(e) => setPreview(e.currentTarget.open ? text : undefined)}
    >
      <summary>
        Preview reply from <bdi>{name}</bdi>
      </summary>
      {preview === text && <textarea aria-label={'Reply from ' + name} readOnly rows={4} value={text} />}
    </details>
  )
}

export function useReplyDismissal(task?: Task, to?: Destination) {
  const { p, snapshot, open, busy } = usePanel()
  const [confirmed, setConfirmed] = useState<string>()
  const moving = task && to && to.id !== task.worker && !p.demo
  const owner = moving ? unique(p.workers, task.worker) : undefined
  const active = moving && owner?.run?.task === task.id ? owner.run : undefined
  const replies = moving
    ? p.messages.filter((m) => m.resume === task.id && m.state === 'sent' && !m.dismissed)
    : []
  const version = moving && task.pendingReplyVersion
  const scope =
    version &&
    owner &&
    replies.length &&
    task.assignmentVersion &&
    to.missionVersion &&
    !p.activityStale &&
    !p.storageHold &&
    snapshot &&
    unique(snapshot.projects, p.id) === p &&
    unique(p.tasks, task.id) === task &&
    unique(p.workers, to.id)?.missionVersion === to.missionVersion
      ? JSON.stringify([
          p.id,
          task.id,
          task.worker,
          task.assignmentVersion,
          active?.key,
          active?.turn,
          to.id,
          to.missionVersion,
          version,
        ])
      : undefined
  // Reopening the same destination must never restore a discarded confirmation.
  if (confirmed && confirmed !== scope) setConfirmed(undefined)
  if (!version && !replies.length) return { blocked: false }
  if (!scope || !version)
    return {
      blocked: true,
      panel: (
        <p className="rd-warn" role="status">
          Pending replies could not be verified. Wait for a fresh project snapshot before moving this task.
        </p>
      ),
    }

  const checked = scope === confirmed
  const pair = messagePairs(p)
  return {
    blocked: !checked,
    fields: checked ? { expectedReplyDismissal: version } : undefined,
    panel: (
      <div className="rd-box rd-stack rd-tight">
        <strong className="rd-warn">
          {replies.length === 1 ? '1 pending reply' : replies.length + ' pending replies'}
        </strong>
        <p>
          Moving this task dismisses pending replies. Moving back won’t restore delivery. Replies stay in
          Correspondence and won’t be forwarded to the new agent.
        </p>
        <details>
          <summary>Review pending replies</summary>
          {moveSourceAttempt(p, task) && (
            <p className="rd-muted">
              To share details for one attempt only, use Reassign. After checking dismissal, paste selected
              details into Remaining work in the continuation note.
            </p>
          )}
          {replies.map((m, i) => {
            const links = pair(m)
            const sender = unique(p.workers, m.from)
            if (
              !sender ||
              typeof m.text !== 'string' ||
              !m.text.trim() ||
              links?.reply !== m ||
              links.request !== task ||
              m.to !== task.worker
            )
              return (
                <p key={i} className="rd-muted">
                  Reply link unavailable
                </p>
              )
            const name = m.createdByUser || links.question?.actedByUser ? 'you' : agentName(p, sender)
            return (
              // The dismissal version in scope binds the question, reply and both worker identities.
              <div key={JSON.stringify([scope, m.id])}>
                <ReplyPreview name={name} text={m.text} />
                <button
                  type="button"
                  className="rd-link"
                  onClick={() => open({ kind: 'message', id: m.id, returnToMove: true })}
                >
                  Open reply from {name}
                </button>
              </div>
            )
          })}
        </details>
        <label className="rd-check" key={scope}>
          <input
            type="checkbox"
            disabled={busy}
            checked={checked}
            onChange={(e) => setConfirmed(e.target.checked ? scope : undefined)}
          />
          Dismiss pending replies when moving this task
        </label>
      </div>
    ),
  }
}
