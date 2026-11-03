import { useRef, useState } from 'react'
import { reviewedSource } from '../../server/providers/claude/reviewed.mjs'
import { privateText } from '../../server/files/private.mjs'
import type { Issue } from '../types'
import { useIntentKey } from '../useIntentKey'
import { usePanel } from './context'

export function AntigravityReview({ issue }: { issue: Issue }) {
  const { p, busy, run, snapshot } = usePanel()
  const [excerpt, pick] = useState('')
  const [question, ask] = useState('')
  const source = useRef<HTMLTextAreaElement>(null)
  const { keyFor } = useIntentKey()
  const attempt = issue.acceptance?.attempt
  const profile = snapshot?.antigravity
  const opinion = issue.secondOpinion
  if (!attempt || !reviewedSource(p, issue.id, attempt) || (!profile && !opinion)) return null
  const disabled = busy || !!p.activityStale || !!p.storageHold
  const payload = {
    issue: issue.id,
    attempt,
    binding: profile?.binding,
    previous: opinion?.id,
    question,
    excerpt,
  }
  const eligible =
    !!excerpt.trim() &&
    excerpt.length <= 8000 &&
    !!question.trim() &&
    !privateText(question) &&
    !privateText(excerpt)
  return (
    <details className="rd-box" open={!!opinion}>
      <summary>Second opinion from Antigravity</summary>
      <div className="rd-stack">
        {opinion && (
          <strong>
            {opinion.account} · {opinion.status}
          </strong>
        )}
        {opinion?.status === 'completed' ? (
          <>
            <p className="rd-copy">{opinion.question}</p>
            <p className="rd-copy" dir="auto">
              {opinion.text}
            </p>
          </>
        ) : opinion?.status === 'running' ? (
          <button
            className="rd-btn"
            type="button"
            disabled={disabled}
            onClick={() => void run('stopAntigravityReview', { issue: issue.id, review: opinion.id })}
          >
            Stop Antigravity review
          </button>
        ) : (
          profile && (
            <>
              {opinion?.status === 'interrupted' && (
                <p className="rd-warn">
                  No verified answer. Check the CLI session and usage before sending again.
                </p>
              )}
              <label className="rd-field">
                Choose text for an independent review
                <textarea readOnly rows={5} ref={source} value={issue.result} />
              </label>
              <button
                type="button"
                className="rd-btn"
                onClick={() => {
                  const field = source.current
                  if (field) pick(field.value.slice(field.selectionStart, field.selectionEnd))
                }}
              >
                Use highlighted excerpt
              </button>
              {excerpt && (
                <p className="rd-copy" dir="auto">
                  {excerpt}
                </p>
              )}
              <label className="rd-field">
                Question for Antigravity
                <textarea
                  rows={2}
                  disabled={busy}
                  value={question}
                  maxLength={500}
                  onChange={(e) => ask(e.target.value)}
                />
              </label>
              <p className="rd-muted">
                Send the question and up to 8,000 selected characters to a fresh CLI session on profile{' '}
                {profile.account}. Check for secrets and confirm sign-in in the CLI. Its permissions and
                charges apply separately from Relay budgets.
              </p>
              {excerpt && question && !eligible && (
                <p className="rd-warn">Check the length and remove any credentials.</p>
              )}
              <button
                type="button"
                className="rd-primary"
                disabled={disabled || p.paused || !eligible}
                onClick={() => void run('startAntigravityReview', { ...payload, key: keyFor(payload) })}
              >
                Send to Antigravity
              </button>
            </>
          )
        )}
      </div>
    </details>
  )
}
