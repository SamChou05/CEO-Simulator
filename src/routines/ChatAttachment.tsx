import { useId, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { FileText, Paperclip, TextSelect, X } from 'lucide-react'
import type { ChatSource } from './chatStore'
import { validChatSource } from './chatRequest'
import './chat-attachment.css'

export type AttachmentReview = { source: ChatSource; mode: 'attach' | 'sent' | 'pending' }
type Props = { source: ChatSource; review: (info: AttachmentReview) => void }

function describe(source: ChatSource) {
  const label = source.scope === 'selection' ? 'Selected text' : 'Full draft'
  return (
    label +
    ' · ' +
    source.text.length.toLocaleString() +
    ' ' +
    (source.text.length === 1 ? 'character' : 'characters')
  )
}

// A duplicate elsewhere in a long document must not hide a redaction.
function differs(source: ChatSource, draft?: string) {
  if (draft === undefined) return false
  if (source.offset !== undefined) return !draft.startsWith(source.text, source.offset)
  return source.scope === 'selection' ? !draft.includes(source.text) : draft !== source.text
}

export function PendingAttachment({
  source,
  draft,
  review,
  remove,
}: Props & { draft?: string; remove: () => void }) {
  const description = useId()
  const changed = differs(source, draft)
  return (
    <div className="relay-attachment" data-differs={changed}>
      <button
        type="button"
        aria-label="Review attachment"
        aria-describedby={description}
        title="Review the exact text attached to this message"
        onClick={() => review({ source, mode: 'pending' })}
      >
        {source.scope === 'selection' ? <TextSelect size={16} /> : <FileText size={16} />}
        <span id={description}>
          <strong>{describe(source)}</strong>
          <small role="status">
            {changed ? 'Differs from current draft' : 'Attached to this message only'}
          </small>
        </span>
        <span className="relay-attachment-review">Review</span>
      </button>
      <button type="button" aria-label="Remove attachment" title="Remove attachment" onClick={remove}>
        <X size={16} />
      </button>
    </div>
  )
}

export function SentAttachment({ source, review }: Props) {
  return (
    <button
      type="button"
      className="relay-sent-attachment"
      aria-label="View sent attachment"
      title="View sent attachment"
      onClick={() => review({ source, mode: 'sent' })}
    >
      <Paperclip size={14} />
      {describe(source)}
    </button>
  )
}

type ReviewProps = {
  draft?: string
  info: AttachmentReview
  replacing: boolean
  disabled: boolean
  close: () => void
  attach: (source?: ChatSource) => void
}
export function ReviewAttachment({
  info: { mode, source },
  draft,
  replacing,
  disabled,
  close,
  attach,
}: ReviewProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const title =
    mode === 'attach' ? 'Attach to chat' : mode === 'sent' ? 'Sent attachment' : 'Review attachment'
  const valid = validChatSource(source.text)
  const warn = mode !== 'attach' && differs(source, draft)
  const warning = useId()
  return createPortal(
    <dialog
      className="draft-review attachment-review"
      ref={dialog}
      aria-label={title}
      aria-describedby={warn ? warning : undefined}
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <Paperclip size={17} />
        <h2>{title}</h2>
        <span>{describe(source)}</span>
      </header>
      {warn && (
        <p className="attachment-warning" id={warning}>
          This copy differs from the current draft and may include removed text.
          {mode === 'pending' && ' To share your edits, attach the updated text again.'}
        </p>
      )}
      <pre tabIndex={0}>{source.text}</pre>
      {valid ? (
        <p>
          {mode === 'sent'
            ? 'This is the copy sent with that message.'
            : 'Codex gets this exact copy when you send your message. Later edits won’t change it.'}{' '}
          Follow-ups can include the reply. The attachment stays out unless you attach it again.
        </p>
      ) : (
        <p role="alert">
          {!source.text.trim()
            ? 'Select a passage that contains text.'
            : source.text.length > 100000
              ? 'Select up to 100,000 characters to attach.'
              : 'Remove invalid characters or choose a different passage.'}
        </p>
      )}
      {replacing && mode !== 'pending' && <p>Attaching this copy will replace the current attachment.</p>}
      <footer>
        <button className="btn" onClick={close}>
          {mode === 'attach' ? 'Cancel' : 'Close'}
        </button>
        {mode === 'pending' ? (
          <button className="btn" disabled={disabled} onClick={() => attach()}>
            Remove attachment
          </button>
        ) : (
          <button className="btn primary" disabled={disabled || !valid} onClick={() => attach(source)}>
            <Paperclip size={15} />
            {replacing ? 'Replace attachment' : mode === 'sent' ? 'Attach again' : 'Attach to message'}
          </button>
        )}
      </footer>
    </dialog>,
    document.body,
  )
}

export function DraftIntro({
  text,
  attached,
  empty,
  remaining,
  blocked,
  review,
  quote,
}: {
  text: string
  attached: boolean
  empty: boolean
  remaining: number
  blocked: boolean
  review: Props['review']
  quote: (text: string) => void
}) {
  return (
    <div className="relay-file-intro">
      <img src="/relay.svg" alt="" width={28} />
      {attached ? (
        <>
          <h2>What would you like to know?</h2>
          <p>
            Relay will use the attached copy. You can keep editing the draft without changing what you send.
          </p>
          {empty && (
            <div className="relay-source-prompts">
              {[
                ['Summarize', 'Summarize the main points and flag any open questions.'],
                ['List next steps', 'List the next steps, owners and due dates. Mark anything missing.'],
                [
                  'Build a workspace',
                  'Propose a reusable workspace to manage this kind of work. Keep private details out of the setup.',
                ],
              ].map(([label, prompt]) => (
                <button type="button" key={label} disabled={blocked} onClick={() => quote(prompt)}>
                  {label}
                </button>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <h2>Work on this draft</h2>
          <p>
            Attach the full draft to ask about it, or select a passage in the editor and choose{' '}
            <strong>Attach</strong>. You can review the text before sending.
          </p>
          {!!text.trim() && (
            <div className="relay-source-actions">
              <button
                type="button"
                className="btn"
                disabled={blocked}
                onClick={() => review({ source: { scope: 'draft', text, origin: 'file' }, mode: 'attach' })}
              >
                <Paperclip size={14} /> Attach full draft
              </button>
              {empty && text.length <= remaining && (
                <button type="button" className="relay-quote" disabled={blocked} onClick={() => quote(text)}>
                  Add draft to message
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
