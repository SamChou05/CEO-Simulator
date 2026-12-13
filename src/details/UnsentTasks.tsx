import { useRef, useState, type MouseEvent } from 'react'
import { ChevronRight, Copy, FileClock, Trash2 } from 'lucide-react'
import type { TaskRecovery, UnsentTask } from '../taskRecovery'
import { usePanel } from './context'
import { date } from './format'
import './unsent-tasks.css'

function SavedText({ content }: Pick<UnsentTask, 'content'>) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [notice, setNotice] = useState('')
  const text = [
    ['Goal', content.title],
    ['Context', content.context],
    ['Expected result', content.expected],
    ['File scope', content.files],
  ]
    .filter(([, value]) => value)
    .map(([label, value]) => label + '\n' + value)
    .join('\n\n')
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setNotice('Copied')
    } catch {
      field.current?.select()
      setNotice('Use your copy shortcut to copy the selected text.')
    }
  }
  return (
    <>
      <textarea readOnly rows={4} aria-label="Saved draft text" value={text} ref={field} />
      <div className="rd-inline rd-wrap">
        <button type="button" onClick={copy} className="rd-link">
          <Copy size={13} />
          Copy draft text
        </button>
        <span role="status" className="rd-muted">
          {notice}
        </span>
      </div>
    </>
  )
}

function Unconfirmed({ matchingTask, reason }: Pick<UnsentTask, 'matchingTask' | 'reason'>) {
  const { open } = usePanel()
  return (
    <div role="status" className="rd-box rd-callout">
      Submission unconfirmed.{' '}
      {matchingTask ? (
        <>
          One task matches a request ID from this draft. Sending edits can create another task.{' '}
          <button
            key={matchingTask}
            type="button"
            className="rd-link"
            onClick={() => open({ kind: 'task', id: matchingTask })}
          >
            Open matching task
          </button>
        </>
      ) : reason ? (
        'Check Tasks before creating another task.'
      ) : (
        'Check Tasks first. An exact retry reuses the original request. Edited details can create a new task.'
      )}
    </div>
  )
}

export function UnsentTasks({ recovery }: { recovery?: TaskRecovery }) {
  const { busy } = usePanel()
  const summaryRef = useRef<HTMLElement>(null)
  const [confirm, setConfirm] = useState<string>()
  const [notice, setNotice] = useState('')
  const [attempted, setAttempted] = useState(false)
  if (!recovery) return null
  const { items, pristine, resume, discard } = recovery
  if (!pristine && !busy && (attempted || recovery.matchingTask))
    return <Unconfirmed matchingTask={recovery.matchingTask} />
  if (!items.length) return null
  if (!pristine) return <p className="rd-muted">Reopen New task to recover other drafts.</p>

  function choose(event: MouseEvent<HTMLButtonElement>, item: UnsentTask, remove = false) {
    const goal = event.currentTarget.form?.elements.namedItem('title')
    const saved = remove ? discard(item.id) : !item.reason && resume(item.id)
    setConfirm(undefined)
    if (!saved) {
      setNotice('This draft changed or is no longer available. Review the list again.')
      return
    }
    setNotice('')
    if (!remove && item.submitted) setAttempted(true)
    if (remove && items.length > 1) summaryRef.current?.focus()
    else if (goal instanceof HTMLTextAreaElement) goal.focus()
  }

  return (
    <details
      className="rd-deps rd-unsent"
      onToggle={(e) => {
        if (!e.currentTarget.open) setConfirm(undefined)
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || !e.currentTarget.open) return
        e.preventDefault()
        if (confirm) setConfirm(undefined)
        else e.currentTarget.open = false
        summaryRef.current?.focus()
      }}
    >
      <summary ref={summaryRef}>
        <FileClock size={15} /> Unsent tasks ({items.length}) <ChevronRight size={14} />
      </summary>
      <div className="rd-stack rd-tight">
        <p className="rd-muted">
          This tab keeps up to 8 drafts per project in memory until reload. Resuming opens a draft for review
          without sending it.
        </p>
        {notice && (
          <p className="rd-warn" role="alert">
            {notice}
          </p>
        )}
        {items.map((item) => {
          const { content, dependencies, decisions } = item
          const key = JSON.stringify([item.id, item.at, item.reason, item.submitted])
          const summary = [
            dependencies && (dependencies === 1 ? '1 dependency' : dependencies + ' dependencies'),
            decisions && (decisions === 1 ? '1 decision' : decisions + ' decisions'),
          ]
            .filter(Boolean)
            .join(' · ')
          return (
            <article className="rd-stack rd-tight rd-box" key={key}>
              <div className="rd-inline rd-wrap rd-space">
                <strong>
                  <bdi>{item.agent}</bdi>
                </strong>
                <span className="rd-muted">{date(item.at)}</span>
              </div>
              <p className="rd-copy rd-unsent-goal" dir="auto">
                {content.title.trim() ? content.title : 'No goal yet'}
              </p>
              {summary && <span className="rd-muted">{summary}</span>}
              {item.submitted && <Unconfirmed matchingTask={item.matchingTask} reason={item.reason} />}
              {item.reason && (
                <>
                  <p className="rd-muted">{item.reason}</p>
                  <SavedText content={content} />
                </>
              )}
              {confirm === key ? (
                <>
                  <p role="alert">
                    Discard this draft?{' '}
                    {item.submitted
                      ? 'Any task already sent will remain assigned.'
                      : 'This cannot be undone.'}
                  </p>
                  <div className="rd-inline rd-wrap" key="confirm">
                    <button
                      type="button"
                      autoFocus
                      className="rd-btn rd-mini"
                      onClick={() => setConfirm(undefined)}
                    >
                      Keep draft
                    </button>
                    <button
                      type="button"
                      className="rd-danger rd-mini"
                      onClick={(e) => choose(e, item, true)}
                    >
                      Confirm discard
                    </button>
                  </div>
                </>
              ) : (
                <div className="rd-inline rd-wrap rd-space" key="actions">
                  {!item.reason && (
                    <button type="button" className="rd-btn rd-mini" onClick={(e) => choose(e, item)}>
                      Resume draft
                    </button>
                  )}
                  <button type="button" className="rd-link rd-warn" onClick={() => setConfirm(key)}>
                    <Trash2 size={13} />
                    Discard draft
                  </button>
                </div>
              )}
            </article>
          )
        })}
      </div>
    </details>
  )
}
