import { useRef, useState } from 'react'
import { freshTextWorker, reviewedSource } from '../../server/providers/claude/reviewed.mjs'
import { uniqueById } from '../records'
import type { Issue } from '../types'
import { useIntentKey } from '../useIntentKey'
import { threadAccount } from './AccountSelect'
import { usePanel } from './context'

export function ReviewedText({ issue }: { issue: Issue }) {
  const scope = usePanel()
  const { p, busy, run, open } = scope
  const [recipient, select] = useState('')
  const [question, ask] = useState('')
  const [excerpt, pick] = useState('')
  const source = useRef<HTMLTextAreaElement>(null)
  const { keyFor } = useIntentKey()
  const attempt = issue.acceptance?.attempt
  const match = reviewedSource(p, issue.id, attempt)
  if (!match || !issue.result || !attempt) return null
  const targets = uniqueById(p.workers).filter(
    (w) => w.missionVersion && freshTextWorker(p, w) && !threadAccount(scope, w).problem,
  )
  const matches = targets.filter((w) => w.missionVersion === recipient)
  const chosen = matches.length === 1 ? matches[0] : undefined
  if (recipient && !chosen) select('')
  if (!targets.length && !excerpt && !question) return null
  const from = threadAccount(scope, match.worker)
  const fromAccount = match.worker.accountId ?? 'default'
  function highlight() {
    const area = source.current
    if (!area) return
    const selected = area.value.slice(area.selectionStart, area.selectionEnd)
    pick(selected.trim() ? selected : '')
  }
  const valid =
    excerpt.trim() &&
    excerpt.length <= 8000 &&
    issue.result.includes(excerpt) &&
    !/[\ud800-\udfff]/u.test(excerpt)
  return (
    <details className="rd-box">
      <summary>Share an excerpt with Claude</summary>
      <div className="rd-stack">
        <span>
          From Codex · {from.name ?? fromAccount} · {match.attempt.settings?.model || 'Model unknown'}
        </span>
        <label className="rd-field">
          New Claude agent
          <select value={chosen ? recipient : ''} onChange={(e) => select(e.target.value)} disabled={busy}>
            <option value="" disabled>
              {targets.length ? 'Select an agent' : 'No fresh Claude agent available'}
            </option>
            {targets.map((w) => (
              <option key={w.id} value={w.missionVersion}>
                {w.name} · {threadAccount(scope, w).name} · {w.model} · {w.effort}
              </option>
            ))}
          </select>
        </label>
        <label className="rd-field">
          Select text from the accepted result
          <textarea readOnly rows={5} ref={source} value={issue.result} />
        </label>
        <button type="button" className="rd-btn" disabled={busy} onClick={highlight}>
          Use selected text
        </button>
        {excerpt && (
          <div role="status">
            {valid ? (
              <>
                <strong>Excerpt to share</strong>
                <p className="rd-copy" dir="auto">
                  {excerpt}
                </p>
              </>
            ) : (
              'Select a complete excerpt up to 8,000 characters.'
            )}
          </div>
        )}
        <label className="rd-field">
          Question for Claude
          <textarea
            rows={2}
            value={question}
            disabled={busy}
            maxLength={500}
            onChange={(e) => ask(e.target.value)}
          />
        </label>
        <p className="rd-muted">
          Only the question and excerpt go to a fresh conversation. No project brief, agent instructions,
          decisions, files or history. Check for secrets before sending. API charges may apply.
        </p>
        <button
          className="rd-primary"
          type="button"
          disabled={busy || !valid || !question.trim() || !chosen}
          onClick={() => {
            if (!chosen || !valid || !question.trim()) return
            const fields = {
              worker: chosen.id,
              expectedTaskOwner: chosen.missionVersion,
              title: question.trim(),
              context: excerpt,
              review: true,
              reviewedText: { issue: issue.id, attempt, fromAccount, toAccount: chosen.accountId },
            }
            void run('task', { ...fields, key: keyFor(fields) }, (id) => open({ kind: 'task', id }))
          }}
        >
          Send excerpt to Claude
        </button>
      </div>
    </details>
  )
}
