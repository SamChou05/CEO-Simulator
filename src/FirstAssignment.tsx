import { useState } from 'react'
import { ArrowUp, Copy, Plus } from 'lucide-react'
import { matchesDefaults, projectDefaults } from '../server/project-defaults.mjs'
import type { Action, Project } from './types'
import type { useFirstAssignment } from './useFirstAssignment'
import { Avatar } from './Avatar'
import './first-assignment.css'

type Props = {
  p: Project
  act: Action
  state: ReturnType<typeof useFirstAssignment>
  queue?: string
  add: () => void
}

export function FirstAssignment({ p, act, state, queue, add }: Props) {
  const { eligible, draft, update, submit, input } = state
  const [copied, setCopied] = useState(false)
  const text = draft?.text ?? ''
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
  const field = (
    <textarea
      ref={input}
      aria-label="First assignment"
      value={text}
      placeholder="Describe the task and what you want back…"
      rows={eligible ? 4 : 2}
      readOnly={!!draft?.key}
      onChange={(e) => {
        setCopied(false)
        update(
          e.target.value
            ? { text: e.target.value, expectedDefaults: draft?.expectedDefaults ?? projectDefaults(p) }
            : undefined,
        )
      }}
      onKeyDown={(e) => {
        if (!eligible || e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.nativeEvent.isComposing) return
        e.preventDefault()
        if (!e.repeat && !disabled) void submit(act)
      }}
    />
  )
  const discard = (
    <button className="link" type="button" onClick={() => update()}>
      Discard draft
    </button>
  )
  if (!eligible)
    return (
      <div className="first-recovery">
        <span role="status">
          {draft?.status === 'retry'
            ? 'Delivery unconfirmed. Check Tasks before sending this draft elsewhere.'
            : status || 'Project changed. This draft hasn’t been assigned.'}
        </span>
        {field}
        <div>
          <button
            className="btn"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(text)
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
          <p>Start a new thread in this checkout.</p>
        </div>
      </div>
      <div className="first-composer">
        {field}
        <div>
          <span>
            {[p.model || 'Project default', p.effort, p.defaultReview && 'Review required']
              .filter(Boolean)
              .join(' · ')}
          </span>
          <button className="btn primary" disabled={disabled} title={action + ' (⌘/Ctrl + Enter)'}>
            {action} <ArrowUp size={16} />
          </button>
        </div>
      </div>
      {changed && !busy ? (
        <p role="status">
          Project defaults changed.{' '}
          {draft.key ? (
            <>Check Tasks before trying a new assignment. {discard}</>
          ) : (
            <button
              className="link"
              type="button"
              onClick={() => update({ text, expectedDefaults: projectDefaults(p) })}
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
        <span>Customize or resume a thread</span>
      </div>
    </form>
  )
}
