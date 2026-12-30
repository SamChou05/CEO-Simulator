import { useState } from 'react'
import { handoffText, validClaudeDraft } from '../../server/providers/claude/handoff.mjs'
import type { Panel, Project, Action } from '../types'
import { unique } from '../records'
import type { useTerminal } from './useTerminal'

export type Handoff = NonNullable<Panel['claudeHandoff']>

export function ClaudeHandoff({
  target,
  p,
  terminal,
  act,
  eligible,
}: {
  target: Handoff
  p: Project
  terminal: ReturnType<typeof useTerminal>
  act: Action
  eligible: boolean
}) {
  const issue = unique(p.issues, target.issue)
  const owner = unique(p.workers, target.worker)
  const task = unique(p.tasks, issue?.task)
  const { session, active, catalog } = terminal
  const [brief, setBrief] = useState(() => (issue?.reason ?? '').replace(/[\r\n\t\u2028\u2029]+/gu, ' '))
  const [mode, setMode] = useState<'draft' | 'waiting' | 'review'>('draft')
  const [answer, setAnswer] = useState('')
  const [sending, setSending] = useState(false)
  const [notice, setNotice] = useState('')
  const [delivered, setDelivered] = useState(false)
  if (delivered)
    return (
      <div role="status" className="term-info">
        Report returned to {owner?.name ?? 'the original turn'}.
      </div>
    )
  if (sending && issue?.closed)
    return (
      <div role="status" className="term-info">
        Confirming delivery…
      </div>
    )
  if (
    !issue?.claudeHandoff ||
    issue.closed ||
    issue.answerVersion !== target.version ||
    issue.worker !== owner?.id ||
    !owner?.run?.turn ||
    owner.run.stop ||
    owner.run.finishing ||
    task?.status !== 'blocked' ||
    owner.run.task !== task.id ||
    owner.archived ||
    owner.threadAccountMismatch
  )
    return (
      <div role="status" className="term-info">
        This handoff is closed or changed. Check the original thread in Inbox.
      </div>
    )
  if (!session?.claudeProfile)
    return <div className="term-info">Open Claude Code or select a Claude tab for {owner.name}’s brief.</div>
  const disabled = !eligible || sending || !!p.storageHold || !!p.activityStale
  function insert() {
    if (disabled || !session?.claudeProfile || !terminal.writable || !validClaudeDraft(brief)) return
    terminal.send({
      type: 'draftClaude',
      id: active,
      profile: session.claudeProfile,
      ...target,
      checkout: catalog?.checkout,
      text: brief,
    })
    setMode('waiting')
    terminal.focus()
  }
  function review() {
    const selection = terminal.selection()
    if (!answer && selection && selection.length <= 24000) setAnswer(selection)
    setMode('review')
  }
  async function deliver() {
    if (disabled || !handoffText(answer, 24000)) return
    setSending(true)
    setNotice('')
    try {
      await act('resolve', {
        id: target.issue,
        expectedAnswerVersion: target.version,
        claudeReply: 'report',
        answer,
      })
      setDelivered(true)
    } catch {
      setNotice('Delivery unconfirmed. Check Inbox before trying again.')
      setSending(false)
    }
  }
  return (
    <section className="term-review term-handoff" aria-label="Claude handoff">
      <strong>
        <bdi>{owner.name}</bdi> → Claude · {session.claudeProfile}
      </strong>
      {mode === 'draft' && (
        <>
          <textarea
            aria-label="Brief for Claude Code"
            rows={2}
            maxLength={6000}
            value={brief}
            onChange={(e) => setBrief(e.target.value)}
          />
          {!validClaudeDraft(brief) && (
            <small role="alert">Use one plain line without commands, controls or credentials.</small>
          )}
          <small>
            Wait for an empty Claude Code prompt. Check the account and remove sensitive details. Insert only
            types the brief.
          </small>
        </>
      )}
      {mode === 'waiting' && (
        <small>
          {terminal.error || !terminal.writable
            ? 'Check the Claude Code session before continuing. You can review an existing answer here.'
            : 'Check that the brief appears in Claude Code, then press Enter to submit. Select Claude’s answer below and review it here.'}
        </small>
      )}
      {mode === 'review' && (
        <>
          <textarea
            aria-label={'Report for ' + owner.name}
            rows={3}
            disabled={sending}
            placeholder="Paste the answer here or use selected terminal text."
            value={answer}
            onChange={(e) => setAnswer(e.target.value)}
          />
          <small>
            {answer && !handoffText(answer, 24000)
              ? 'Remove credentials or control characters and limit the answer to 24,000 characters.'
              : 'Only this text returns to the waiting turn. It stays in the thread and Inbox history.'}
          </small>
        </>
      )}
      <div className="term-confirm">
        {mode === 'draft' && (
          <button
            className="btn primary"
            disabled={disabled || !terminal.writable || !validClaudeDraft(brief)}
            onClick={insert}
          >
            Insert brief
          </button>
        )}
        {mode !== 'draft' && (
          <button className="btn" disabled={sending} onClick={() => setMode('draft')}>
            View brief
          </button>
        )}
        {mode !== 'review' ? (
          <button className="btn" disabled={disabled} onClick={review}>
            Review answer
          </button>
        ) : (
          <button
            className="btn primary"
            disabled={disabled || !handoffText(answer, 24000)}
            onClick={deliver}
          >
            Return to {owner.name}
          </button>
        )}
        {notice && <small role="status">{notice}</small>}
      </div>
    </section>
  )
}
