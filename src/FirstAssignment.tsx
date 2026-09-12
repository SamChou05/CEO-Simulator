import { useState, type KeyboardEvent } from 'react'
import { ArrowUp, Copy, ListChecks, MessagesSquare, Plus } from 'lucide-react'
import { matchesDefaults, projectDefaults } from '../server/project-defaults.mjs'
import { roleModel } from '../server/turn-settings.mjs'
import type { Action, Project } from './types'
import type { useFirstAssignment } from './useFirstAssignment'
import { Avatar } from './Avatar'
import './first-assignment.css'

type Props = {
  p: Project
  act: Action
  state: ReturnType<typeof useFirstAssignment>
  queue?: string
  account?: string
  add: () => void
  discover?: () => void
}

export function FirstAssignment({ p, act, state, queue, account, add, discover }: Props) {
  const { eligible, draft, update, submit, input } = state
  const [copied, setCopied] = useState(false)
  const [showCriteria, setShowCriteria] = useState(false)
  const text = draft?.text ?? ''
  const expected = draft?.expected ?? ''
  const defaults = draft?.expectedDefaults ?? projectDefaults(p)
  const review = draft?.review ?? defaults.defaultReview
  const criteriaVisible = review || showCriteria || !!expected
  const changed = !!draft && !matchesDefaults(p, draft.expectedDefaults)
  const busy = draft?.status === 'sending' || draft?.status === 'saved'
  const disabled = busy || changed || !text.trim() || !!p.activityStale || !!p.storageHold
  const action = draft?.status === 'retry' ? 'Retry' : p.paused || queue ? 'Queue task' : 'Start task'
  const status =
    draft?.status === 'saved'
      ? 'Task saved. Waiting for the workspace to refresh…'
      : draft?.status === 'sending'
        ? 'Sending assignment…'
        : draft?.error
  function edit(change: { text?: string; expected?: string; review?: boolean }) {
    if (draft?.key) return
    setCopied(false)
    const next = { text, expected, review, ...change }
    const override = next.review !== defaults.defaultReview
    update(
      next.text || next.expected || override
        ? {
            text: next.text,
            expected: next.expected,
            expectedDefaults: defaults,
            review: override ? next.review : undefined,
          }
        : undefined,
    )
  }
  function shortcut(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (!eligible || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!e.repeat && !disabled) void submit(act)
  }
  const field = (
    <textarea
      ref={input}
      aria-label="First assignment"
      value={text}
      placeholder="Describe the task and what you want back…"
      rows={eligible ? 4 : 2}
      readOnly={!!draft?.key}
      onChange={(e) => edit({ text: e.target.value })}
      onKeyDown={shortcut}
    />
  )
  const criteria = (
    <label className="first-criteria">
      <span>Expected result</span>
      <textarea
        autoFocus={showCriteria && !review && !expected}
        className="first-expected"
        aria-label="Expected result"
        rows={2}
        value={expected}
        readOnly={!!draft?.key}
        placeholder="Optional · What should Codex verify or deliver?"
        onChange={(e) => {
          setShowCriteria(true)
          edit({ expected: e.target.value })
        }}
        onKeyDown={shortcut}
      />
    </label>
  )
  const discard = (
    <button className="link" type="button" onClick={() => update()}>
      Discard draft
    </button>
  )
  if (!eligible && !text && !expected) return null
  if (!eligible)
    return (
      <div className="first-recovery">
        <span role="status">
          {draft?.status === 'retry'
            ? 'Delivery unconfirmed. Check Tasks before sending this draft elsewhere.'
            : status || 'Project changed. This draft hasn’t been assigned.'}
        </span>
        {field}
        {expected && criteria}
        <div>
          <button
            className="btn"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(
                  [text, expected && 'Expected result: ' + expected].filter(Boolean).join('\n\n'),
                )
                setCopied(true)
              } catch {
                input.current?.select()
              }
            }}
          >
            <Copy size={14} />
            {copied ? 'Copied' : 'Copy'}
          </button>
          {!busy && discard}
        </div>
      </div>
    )
  return (
    <form
      className="empty-office first-assignment"
      onSubmit={(e) => {
        e.preventDefault()
        void submit(act)
      }}
    >
      <div className="first-heading">
        <Avatar size={40} />
        <div>
          <h2>What should Codex work on?</h2>
          <p>
            {[
              'New thread in this checkout',
              account && account + ' account',
              roleModel(p, {}) || p.model,
              p.effortPolicy && p.effortPolicy !== 'off' ? 'Role effort policy' : p.effort,
            ]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
      </div>
      <div className="first-composer">
        {field}
        {criteriaVisible && criteria}
        <div>
          <label
            className="first-review"
            title="Send the result to your inbox before marking this task complete"
          >
            <input
              type="checkbox"
              checked={review}
              disabled={!!draft?.key || changed}
              onChange={(e) => edit({ review: e.target.checked })}
            />
            Review result
          </label>
          {!criteriaVisible && !draft?.key && (
            <button
              type="button"
              className="first-show-criteria"
              title="Add expected result"
              aria-label="Add expected result"
              onClick={() => setShowCriteria(true)}
            >
              <ListChecks size={16} />
              <span>Add expected result</span>
            </button>
          )}
          <button className="btn primary" disabled={disabled} title={action + ' (⌘/Ctrl + Enter)'}>
            {action} <ArrowUp size={16} />
          </button>
        </div>
      </div>
      {review && !changed && (
        <p className="first-review-hint">You’ll review the result in Inbox before this task is complete.</p>
      )}
      {changed && !busy ? (
        <p role="status">
          Project defaults changed. {p.defaultReview ? 'Review will be on.' : 'Review will be off.'}{' '}
          {draft.key ? (
            <>Check Tasks before trying a new assignment. {discard}</>
          ) : (
            <button
              className="link"
              type="button"
              onClick={() => update({ text, expected, expectedDefaults: projectDefaults(p) })}
            >
              Use current settings
            </button>
          )}
        </p>
      ) : (
        status && (
          <p role="status">
            {status} {draft?.status === 'retry' && discard}
          </p>
        )
      )}
      {draft?.temporary && <p role="status">Tab storage is unavailable. Check Tasks if you reload.</p>}
      <div className="first-options">
        <button type="button" className="btn" onClick={add} disabled={busy}>
          <Plus size={15} />
          Add agent
        </button>
        {discover && !p.demo ? (
          <button type="button" className="btn" onClick={discover} disabled={busy}>
            <MessagesSquare size={15} />
            Find Codex threads
          </button>
        ) : (
          <span>Customize or resume a thread</span>
        )}
      </div>
    </form>
  )
}
