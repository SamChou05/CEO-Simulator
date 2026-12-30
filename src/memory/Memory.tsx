import { sharingIssue } from '../../server/memory-sharing.mjs'
import { BookOpen, Globe2, LockKeyhole, RefreshCw, X } from 'lucide-react'
import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { deskRequest } from '../desks/data'
import { deskNames } from '../desks/types'
import { protectWork } from '../protectWork'
import type { Action, Item, Snapshot } from './model'
import './memory.css'

type Props = { space: string; close: () => void }
type Review =
  | { action: 'learn' }
  | { action: 'clear'; expected: number }
  | { action: 'forget' | 'edit' | 'share' | 'revoke'; item: Item }

const labels = { fact: 'Fact', event: 'Event', preference: 'Preference', procedure: 'Procedure' }
const headings = {
  learn: 'Add preference',
  edit: 'Edit memory',
  share: 'Share across workspaces',
  revoke: 'Revoke sharing?',
  forget: 'Forget this memory?',
  clear: 'Clear workspace memory?',
}
const confirmLabels = {
  learn: 'Save preference',
  edit: 'Save changes',
  share: 'Confirm sharing',
  revoke: 'Confirm revoke',
  forget: 'Confirm forget',
  clear: 'Confirm clear',
}
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })

function spaceLabel(space: string) {
  return deskNames[space as keyof typeof deskNames] ?? 'This workspace'
}

function canShare(item: Item) {
  return item.scope === 'workspace' && (item.kind === 'preference' || item.kind === 'procedure')
}

function MemoryItem({
  item,
  review,
  busy,
  contribute,
}: {
  item: Item
  review: (next: Review) => void
  busy: boolean
  contribute: boolean
}) {
  const shared = item.scope === 'personal'
  return (
    <article className="memory-item" aria-label={labels[item.kind]} data-id={item.id}>
      <div className="memory-row">
        <strong>{labels[item.kind]}</strong>
        <span className="memory-scope" data-shared={shared}>
          {shared ? <Globe2 size={13} /> : <LockKeyhole size={12} />}
          {shared ? (contribute ? 'Personal' : 'Personal · Sharing paused') : 'This workspace'}
        </span>
        <time dateTime={new Date(item.updatedAt).toISOString()}>{dateFormat.format(item.updatedAt)}</time>
      </div>
      <p className="memory-text" dir="auto">
        {item.text}
      </p>
      <div className="memory-row">
        <details>
          <summary>{shared ? 'About this copy' : 'Sources · ' + item.sources.length}</summary>
          {shared && <p>You approved this wording for other workspaces. Source details stay here.</p>}
          <p>Memory revision {item.revision}</p>
          {item.sources.map((source, i) => (
            <p key={i}>
              {spaceLabel(source.space)} · {source.kind} · <bdi>{source.id}</bdi> · Revision {source.revision}
            </p>
          ))}
        </details>
        <div className="memory-actions">
          {shared ? (
            <button
              className="btn"
              disabled={busy}
              data-action="revoke"
              onClick={() => review({ action: 'revoke', item })}
            >
              Revoke
            </button>
          ) : (
            <>
              <button
                className="btn"
                disabled={busy}
                data-action="edit"
                onClick={() => review({ action: 'edit', item })}
              >
                Edit
              </button>
              {canShare(item) && (
                <button
                  className="btn"
                  disabled={busy || !contribute}
                  data-action="share"
                  onClick={() => review({ action: 'share', item })}
                >
                  Share
                </button>
              )}
              <button
                className="btn memory-danger"
                disabled={busy}
                data-action="forget"
                onClick={() => review({ action: 'forget', item })}
              >
                Forget
              </button>
            </>
          )}
        </div>
      </div>
    </article>
  )
}

// Remount before painting when the host switches workspaces. Never carry an editor or a response across.
export default function Memory(props: Props) {
  return <WorkspaceMemory key={props.space} {...props} />
}

function WorkspaceMemory({ space, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const busyRequest = useRef<AbortController | null>(null)
  const returnTo = useRef<string | null>(null)
  const settingsId = useId()
  const focusTarget = useRef<HTMLHeadingElement>(null)
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [review, setReview] = useState<Review>()
  const [text, setText] = useState('')
  const [preview, setPreview] = useState(false)
  const [discard, setDiscard] = useState(false)

  const request = useCallback(
    async (action: Action) => {
      if (busyRequest.current) return
      const controller = new AbortController()
      busyRequest.current = controller
      setBusy(true)
      setError('')
      try {
        const { result }: { result: Snapshot } = await deskRequest(
          '/memory',
          { space, ...action },
          controller.signal,
        )
        if (controller.signal.aborted) return
        if (
          typeof result?.contribute !== 'boolean' ||
          typeof result.read !== 'boolean' ||
          !Number.isSafeInteger(result.revision) ||
          !Array.isArray(result.items) ||
          result.items.some(
            (item) =>
              item.space !== space ||
              !Array.isArray(item.sources) ||
              item.sources.some((source) => source.space !== space) ||
              (item.scope === 'personal' && item.sources.length > 0),
          )
        ) {
          throw Error('Could not verify the workspace for these memories.')
        }
        setSnapshot(result)
        if (action.action !== 'inspect') {
          setReview(undefined)
          setText('')
          setPreview(false)
        }
      } catch (cause) {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : 'Could not load memory.')
      } finally {
        if (busyRequest.current === controller) {
          busyRequest.current = null
          setBusy(false)
        }
      }
    },
    [space],
  )

  useLayoutEffect(() => {
    const box = dialog.current!
    box.showModal()
    void request({ action: 'inspect' })
    return () => {
      busyRequest.current?.abort()
      busyRequest.current = null
      box.close()
    }
  }, [request])

  const dirty = review?.action === 'edit' ? text !== review.item.text : !!text
  useLayoutEffect(() => {
    const guard = protectWork()
    guard(dirty || (busy && !!snapshot))
    return () => guard(false)
  }, [dirty, busy, snapshot])

  useLayoutEffect(() => {
    if (review) {
      const editor = dialog.current?.querySelector('textarea')
      if (editor) editor.focus()
      else focusTarget.current?.focus()
    } else if (returnTo.current) {
      const target = dialog.current?.querySelector<HTMLButtonElement>(returnTo.current)
      returnTo.current = null
      if (target && !target.disabled) target.focus()
      else dialog.current?.querySelector('button')?.focus()
    }
  }, [review, preview, discard])

  useLayoutEffect(() => {
    if (error) dialog.current?.querySelector('.memory-error')?.scrollIntoView({ block: 'nearest' })
  }, [error])

  function begin(next: Review) {
    returnTo.current =
      next.action === 'clear' || next.action === 'learn'
        ? '[data-action="' + next.action + '"]'
        : '[data-id="' + CSS.escape(next.item.id) + '"] [data-action="' + next.action + '"]'
    setReview(next)
    setText(next.action === 'edit' ? next.item.text : '')
    setError('')
  }

  function cancel() {
    if (busy && snapshot) return
    if (!review) return close()
    if (discard) return setDiscard(false)
    if (preview) return setPreview(false)
    if (dirty) return setDiscard(true)
    leaveReview()
  }

  function leaveReview() {
    setReview(undefined)
    setText('')
    setDiscard(false)
    setPreview(false)
    setError('')
  }

  function settings(key: 'read' | 'contribute', checked: boolean) {
    if (!snapshot) return
    void request({
      action: 'settings',
      expected: snapshot.revision,
      read: snapshot.read,
      contribute: snapshot.contribute,
      [key]: checked,
    })
  }

  function confirm() {
    if (!review) return
    if (review.action === 'clear') return void request(review)
    if (review.action === 'learn') return void request({ action: 'learn', text: text.trim() })
    const { item, action } = review
    const target = { id: item.id, expected: item.revision }
    if (action === 'share' && !preview) return setPreview(true)
    if (action === 'edit' || action === 'share') void request({ action, ...target, text: text.trim() })
    else void request({ action, ...target })
  }

  const stale =
    review &&
    review.action !== 'learn' &&
    snapshot &&
    (review.action === 'clear'
      ? review.expected !== snapshot.revision
      : !snapshot.items.some((item) => item.id === review.item.id && item.revision === review.item.revision))
  const sharing = review?.action === 'share'
  const learning = review?.action === 'learn'
  const writing = sharing || learning || review?.action === 'edit'
  const inputLabel = sharing ? 'General wording' : learning ? 'Preference or correction' : 'Memory text'
  const limit = sharing ? 300 : 1000
  const issue =
    sharing && text.trim() && text.length <= limit
      ? sharingIssue(text.trim(), review.item.text, review.item.sources)
      : ''
  const invalid =
    writing &&
    (!text.trim() ||
      text.length > limit ||
      !!issue ||
      ((sharing || learning) && !snapshot?.contribute) ||
      (review.action === 'edit' && text.trim() === review.item.text))

  return createPortal(
    <dialog
      className="memory-dialog"
      ref={dialog}
      aria-label="Memory"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        cancel()
      }}
    >
      <div className="memory-header">
        <span className="memory-icon">
          <BookOpen size={21} />
        </span>
        <div>
          <h1>Memory</h1>
          <p>{spaceLabel(space)} · Stored on this device</p>
        </div>
        <button
          className="icon-btn"
          title="Refresh memory"
          aria-label="Refresh memory"
          disabled={busy || discard}
          onClick={() => void request({ action: 'inspect' })}
        >
          <RefreshCw size={16} />
        </button>
        <button
          className="icon-btn"
          aria-label={review ? 'Back to memory' : 'Close memory'}
          disabled={busy && !!snapshot}
          onClick={cancel}
        >
          <X size={18} />
        </button>
      </div>
      <div className="memory-body" aria-busy={busy}>
        {error && (
          <div className="memory-error" role="alert">
            {error}
          </div>
        )}
        {!snapshot && busy && <p role="status">Loading memory…</p>}
        {review ? (
          <section className="memory-review">
            <h2 ref={focusTarget} tabIndex={-1}>
              {discard ? 'Discard your changes?' : preview ? 'Sharing preview' : headings[review.action]}
            </h2>
            {discard ? (
              <>
                <p>Your unsaved text will be lost.</p>
                <div className="memory-actions">
                  <button className="btn" onClick={() => setDiscard(false)}>
                    Keep editing
                  </button>
                  <button className="btn memory-danger" onClick={leaveReview}>
                    Discard changes
                  </button>
                </div>
              </>
            ) : (
              <>
                {stale && (
                  <div role="alert">
                    Memory changed elsewhere. {writing && 'Copy any text you want to keep. '}Cancel and review
                    the latest memory.
                  </div>
                )}
                {review.action === 'clear' ? (
                  <p>
                    Remove every memory saved here, including shared copies. Your original work and memory
                    settings stay in place.
                  </p>
                ) : (
                  <>
                    {learning && (
                      <p>
                        Save guidance for this workspace. To replace an existing preference, edit it in Saved
                        memories. You can review and share a general version separately.
                      </p>
                    )}
                    {learning && !snapshot?.contribute && (
                      <p role="alert">Learning is paused. Enable it in this workspace before saving.</p>
                    )}
                    {review.action === 'forget' && (
                      <p>
                        Remove this memory and its shared copy, if any. Your original work stays in place.
                      </p>
                    )}
                    {review.action === 'revoke' && (
                      <p>Stop other workspaces from recalling this shared copy.</p>
                    )}
                    {review.action === 'edit' && canShare(review.item) && (
                      <p>
                        Saving a change also removes any shared copy. You can share a fresh version afterward.
                      </p>
                    )}
                    {sharing && !snapshot?.contribute && (
                      <p role="alert">Sharing is paused. Enable learning in this workspace to share.</p>
                    )}
                    {sharing && (
                      <p>
                        Workspaces with recall enabled can use this personal {review.item.kind} in requests to
                        your model. Only the text you approve will be shared. It replaces any previous shared
                        copy.
                      </p>
                    )}
                    {sharing && !preview && <strong>Original · stays in this workspace</strong>}
                    {!learning && review.action !== 'edit' && (
                      <p className="memory-text memory-sample" dir="auto">
                        {preview ? text.trim() : review.item.text}
                      </p>
                    )}
                    {writing && !preview && (
                      <label>
                        {inputLabel}
                        {sharing && (
                          <span>
                            Describe the format or steps in simple English. Leave out names, client details,
                            dates, figures, links and secrets.
                          </span>
                        )}
                        <textarea
                          aria-label={inputLabel}
                          rows={5}
                          value={text}
                          autoComplete="off"
                          spellCheck={false}
                          readOnly={busy || stale}
                          placeholder={
                            sharing || learning
                              ? 'For example, “Put blockers before progress in status updates.”'
                              : undefined
                          }
                          onChange={(event) => {
                            setText(event.target.value)
                            setError('')
                          }}
                        />
                        <span>
                          {text.length} / {limit} characters
                        </span>
                      </label>
                    )}
                    {text.length > limit && (
                      <p role="alert">Shorten this text to {limit} characters or fewer.</p>
                    )}
                    {issue && <p role="alert">{issue}</p>}
                  </>
                )}
                <div className="memory-actions">
                  <button className="btn" disabled={busy} onClick={cancel}>
                    {preview ? 'Back to editing' : 'Cancel'}
                  </button>
                  <button
                    className={writing ? 'btn primary' : 'btn memory-danger'}
                    disabled={busy || stale || invalid}
                    onClick={confirm}
                  >
                    {sharing && !preview ? 'Preview sharing' : confirmLabels[review.action]}
                  </button>
                </div>
              </>
            )}
          </section>
        ) : (
          snapshot && (
            <>
              <section className="memory-settings" aria-label="Memory settings">
                <label>
                  <input
                    type="checkbox"
                    aria-label="Learn from this workspace"
                    aria-describedby={settingsId + '-learn'}
                    checked={snapshot.contribute}
                    disabled={busy}
                    onChange={(event) => settings('contribute', event.target.checked)}
                  />
                  <span>
                    Learn from this workspace
                    <small id={settingsId + '-learn'}>
                      Save preferences and learn common steps and corrections from approved work in panes,
                      Today and linked plans, saved tasks and posts, and eligible routines. Relay doesn’t
                      automatically save draft or message text in memory.{' '}
                      {!snapshot.contribute && snapshot.items.some((item) => item.scope === 'personal')
                        ? 'Enabling learning will resume sharing your personal copies. Revoke any you want to keep private first.'
                        : 'Turning this off pauses sharing with other workspaces.'}
                    </small>
                  </span>
                </label>
                <label>
                  <input
                    type="checkbox"
                    aria-label="Use memory here"
                    aria-describedby={settingsId + '-read'}
                    checked={snapshot.read}
                    disabled={busy}
                    onChange={(event) => settings('read', event.target.checked)}
                  />
                  <span>
                    Use memory here
                    <small id={settingsId + '-read'}>
                      Choose matching memories to include with a question. Other workspaces can contribute
                      only the general wording you approved for sharing.
                    </small>
                  </span>
                </label>
                <p>Memories never approve actions. Turning these options off keeps saved memories.</p>
              </section>
              <section aria-label="Saved memories">
                <div className="memory-row">
                  <h2>Saved memories · {snapshot.items.length}</h2>
                  <button
                    className="btn"
                    disabled={busy || !snapshot.contribute}
                    data-action="learn"
                    onClick={() => begin({ action: 'learn' })}
                  >
                    Add preference
                  </button>
                  {!!snapshot.items.length && (
                    <button
                      className="btn memory-danger"
                      disabled={busy}
                      data-action="clear"
                      onClick={() => begin({ action: 'clear', expected: snapshot.revision })}
                    >
                      Clear all
                    </button>
                  )}
                </div>
                {!snapshot.items.length && (
                  <div className="memory-empty">
                    <LockKeyhole size={22} />
                    <h3>No memories saved here</h3>
                    <p>
                      Facts and events stay in this workspace. You can share a general version of a preference
                      or procedure after reviewing it.
                    </p>
                  </div>
                )}
                {snapshot.items.map((item) => (
                  <MemoryItem
                    key={item.id}
                    item={item}
                    busy={busy}
                    review={begin}
                    contribute={snapshot.contribute}
                  />
                ))}
              </section>
            </>
          )
        )}
      </div>
    </dialog>,
    document.body,
  )
}
