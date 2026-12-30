import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  MessageSquare,
  PenLine,
  Search,
  Square,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { DesignAccount, type useDesignAccount } from '../design/DesignAccount'
import { Rich } from '../details/Rich'
import type { Reply, Chat } from './chatStore'
import { chatRequest, useChatBook } from './chatBook'
import { DraftDivider } from './DraftDivider'
import { WorkingDraft } from './WorkingDraft'
import { ChatSearch } from './ChatSearch'
import './relay-chat.css'

const Message = memo(Rich)

type Props = {
  sidebar: HTMLElement | null
  selection: ReturnType<typeof useDesignAccount>
  review: (reply: Reply) => void
  shortcuts: ReactNode
  children: ReactNode
}

function title(chat: Chat) {
  return (chat.turns[0]?.prompt ?? chat.draft).trim().replace(/\s+/g, ' ').slice(0, 90) || 'Untitled chat'
}

function Answer({
  reply,
  review,
  edit,
  editing,
  hasDraft,
}: Pick<Props, 'review'> & { reply: Reply; edit: () => void; editing: boolean; hasDraft: boolean }) {
  const [copied, set] = useState('')
  const coding = reply.kind === 'coding'
  return (
    <div className="relay-answer">
      <img src="/relay.svg" alt="Relay" width={22} />
      <div>
        <Message text={reply.text} />
        {reply.kind !== 'answer' && (
          <div className="relay-proposal">
            {!coding && (
              <div>
                <strong>{reply.name}</strong>
                <small>{reply.kind === 'routine' ? reply.fields.join(' · ') : 'Custom app'}</small>
              </div>
            )}
            <button className="btn" type="button" onClick={() => review(reply)}>
              {coding ? 'Open Coding' : reply.kind === 'routine' ? 'Review routine' : 'Review app'}{' '}
              <ArrowRight size={14} />
            </button>
          </div>
        )}
        <div className="relay-answer-actions">
          <button
            type="button"
            className="relay-copy"
            onClick={edit}
            aria-label="Edit draft"
            aria-pressed={editing}
          >
            <PenLine size={13} /> {hasDraft ? 'Edit draft · Saved' : 'Edit draft'}
          </button>
          <button
            className="relay-copy"
            type="button"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(reply.text)
                set('Copied')
              } catch {
                set('Select the answer to copy it.')
              }
            }}
          >
            {copied === 'Copied' ? <Check size={13} /> : <Copy size={13} />} {copied || 'Copy answer'}
          </button>
        </div>
      </div>
    </div>
  )
}

export function RelayChat({ sidebar, selection, review, shortcuts, children }: Props) {
  const book = useChatBook()
  const { current, chats } = book
  const [deleting, confirm] = useState(false)
  const [search, find] = useState(false)
  const [working, openDraft] = useState<{ thread: typeof current; turn: number }>()
  const lastFocus = useRef<HTMLElement | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const end = useRef<HTMLDivElement>(null)
  const chat = current?.chat
  const waiting = !!current?.job
  const active = !!chat?.turns.length || waiting
  useEffect(() => {
    if (active) end.current?.scrollIntoView({ block: 'nearest' })
  }, [chat?.id, chat?.turns.length, waiting, active])
  function choose(thread?: typeof current) {
    confirm(false)
    openDraft(undefined)
    input.current?.setCustomValidity('')
    book.select(thread)
    void book.refresh()
    requestAnimationFrame(() => input.current?.focus())
  }
  function openSearch() {
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    void book.refresh()
    find(true)
  }
  function closeSearch() {
    find(false)
    requestAnimationFrame(() => lastFocus.current?.focus())
  }
  useEffect(() => {
    function shortcut(e: KeyboardEvent) {
      if (
        !current ||
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        !(e.metaKey || e.ctrlKey) ||
        e.altKey ||
        e.shiftKey ||
        !input.current?.getClientRects().length ||
        document.querySelector('dialog[open]')
      )
        return
      const key = e.key.toLowerCase()
      if (key !== 'n' && key !== 'f') return
      e.preventDefault()
      if (key === 'n') choose()
      else openSearch()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })
  if (!current || !chat) return <p role="status">Opening chats…</p>
  const context = chatRequest(chat, selection.account).history
  const turn = working?.thread === current ? working.turn : undefined
  const saved = chat.documents?.find((d) => d.turn === turn)
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  function closeDraft() {
    openDraft(undefined)
    requestAnimationFrame(() => input.current?.focus())
  }
  const add = (
    <button type="button" aria-label="New chat" onClick={() => choose()}>
      <SquarePen size={15} />
      New chat <kbd aria-hidden="true">{mod}N</kbd>
    </button>
  )
  return (
    <div className={turn === undefined ? 'relay-single' : 'relay-pair'}>
      <section className={'relay-chat' + (active ? ' has-turns' : '')} aria-label="Chat with Relay">
        {search && (
          <ChatSearch
            chats={chats.map((t) => t.chat)}
            active={chat.id}
            close={closeSearch}
            open={(id) => {
              const thread = chats.find((t) => t.chat.id === id)
              if (thread) {
                find(false)
                choose(thread)
              }
            }}
          />
        )}
        {sidebar &&
          createPortal(
            <nav className="relay-history" aria-label="Chat history">
              <div>
                {add}
                <button type="button" aria-label="Search chats" onClick={openSearch}>
                  <Search size={15} /> Search chats <kbd aria-hidden="true">{mod}F</kbd>
                </button>
              </div>
              {chats.length > 0 && <small>Recent chats</small>}
              {chats.map((t) => (
                <button
                  type="button"
                  key={t.chat.id}
                  aria-current={t === current ? 'page' : undefined}
                  disabled={t.removing}
                  title={title(t.chat)}
                  onClick={() => choose(t)}
                >
                  <MessageSquare size={14} />
                  <span>{title(t.chat)}</span>
                  {t.job ? <small>Working</small> : t.chat.draft && <small>Draft</small>}
                </button>
              ))}
            </nav>,
            sidebar,
          )}
        <div className="relay-mobile-history">
          {add}
          <button type="button" aria-label="Search chats" onClick={openSearch}>
            <Search size={15} />
          </button>
          {chats.length > 0 && (
            <select
              aria-label="Recent chats"
              value={chat.updated ? chat.id : ''}
              onChange={(e) => choose(chats.find((t) => t.chat.id === e.target.value))}
            >
              <option value="" disabled>
                Recent chats
              </option>
              {chats.map((t) => (
                <option key={t.chat.id} value={t.chat.id}>
                  {title(t.chat)}
                </option>
              ))}
            </select>
          )}
        </div>
        {book.unavailable && (
          <div role="alert" className="desk-error">
            Chat history unavailable. Keep a copy before leaving.{' '}
            <button type="button" className="link" onClick={book.refresh}>
              Retry
            </button>
          </div>
        )}
        {!active && <h2>What are you working on?</h2>}
        {active && (
          <div className="relay-transcript" aria-label="Conversation" role="log">
            {chat.turns.map(({ prompt, reply }, index) => (
              <article key={chat.id + ':' + index}>
                <div className="relay-message">{prompt}</div>
                <Answer
                  reply={reply}
                  review={review}
                  edit={() => openDraft({ thread: current, turn: index })}
                  editing={index === turn}
                  hasDraft={
                    !!chat.documents?.some((d) => d.turn === index) && !current.temporary && !current.saving
                  }
                />
              </article>
            ))}
            {waiting && (
              <>
                <div className="relay-message">{chat.draft}</div>
                <div className="relay-wait" role="status">
                  <img width={20} src="/relay.svg" alt="" />
                  Relay is working…
                </div>
              </>
            )}
          </div>
        )}
        <div className="relay-compose">
          {current.error && (
            <div role="alert" className="desk-error">
              {current.error}
            </div>
          )}
          {current.conflict && (
            <div role="status">Another window changed this chat. Your edits are in a separate copy.</div>
          )}
          {current.temporary && (
            <div role="alert" className="desk-error">
              This chat has unsaved changes in this tab. Copy them before leaving.{' '}
              <button type="button" className="link" onClick={() => book.save(current)}>
                Retry saving
              </button>
            </div>
          )}
          {context.length > 0 && !waiting && (
            <details key={chat.id} className="relay-context">
              <summary>
                Review context · {context.length} {context.length === 1 ? 'exchange' : 'exchanges'}
              </summary>
              <div tabIndex={0}>
                <strong>Included with your next message</strong>
                {context.map(({ prompt, reply }, i) => (
                  <section key={i}>
                    <strong>You</strong>
                    <p>{prompt}</p>
                    <strong>Relay</strong>
                    <p>{reply.text}</p>
                    {reply.name && (
                      <>
                        <strong>{reply.name}</strong>
                        <p>{reply.fields.join(' · ')}</p>
                        <p>{reply.instructions}</p>
                      </>
                    )}
                  </section>
                ))}
              </div>
            </details>
          )}
          <form
            onSubmit={(e) => {
              e.preventDefault()
              void book.send(current, selection.account)
            }}
          >
            <textarea
              ref={input}
              rows={active ? 2 : 3}
              aria-label="Message Relay"
              onPaste={(e) => {
                const el = e.currentTarget
                const length = e.clipboardData.getData('text/plain').replace(/\r\n/g, '\n').length
                if (length + el.value.length - (el.selectionEnd - el.selectionStart) > 4000) {
                  e.preventDefault()
                  el.setCustomValidity(
                    'Paste a shorter excerpt. Messages can contain up to 4,000 characters.',
                  )
                  el.reportValidity()
                  el.setCustomValidity('')
                }
              }}
              maxLength={4000}
              placeholder={
                waiting
                  ? 'Waiting for Relay…'
                  : active
                    ? 'Ask a follow-up or change the plan…'
                    : 'Ask a question, paste notes, or describe a workspace…'
              }
              value={waiting ? '' : chat.draft}
              readOnly={waiting || current.removing}
              onChange={(e) => {
                e.currentTarget.setCustomValidity('')
                book.type(e.target.value)
              }}
              onKeyDown={(e) => {
                if (
                  e.key === 'Enter' &&
                  !e.shiftKey &&
                  !e.nativeEvent.isComposing &&
                  !e.repeat &&
                  !e.altKey
                ) {
                  e.preventDefault()
                  if (!waiting) e.currentTarget.form?.requestSubmit()
                }
              }}
            />
            <div className="relay-toolbar">
              <span className="relay-provider">
                <img src="/relay.svg" width={16} alt="" />
                Codex
              </span>
              <DesignAccount selection={selection} disabled={waiting} />
              {chat.draft.length >= 3600 && <small>{chat.draft.length}/4000</small>}
              {waiting ? (
                <button
                  key="cancel"
                  type="button"
                  aria-label="Stop response"
                  title="Stop response"
                  onClick={() => current.job?.abort()}
                >
                  <Square size={14} fill="currentColor" />
                </button>
              ) : (
                <button
                  key="send"
                  type="submit"
                  aria-label="Send message"
                  title="Send message"
                  disabled={!chat.draft.trim() || current.removing}
                >
                  <ArrowUp size={19} strokeWidth={2.4} />
                </button>
              )}
            </div>
          </form>
          <div className="relay-meta">
            <span>
              {current.temporary
                ? 'Only in this tab.'
                : current.saving
                  ? 'Saving…'
                  : 'Chats stay in this browser.'}{' '}
              {chat.turns.length
                ? 'Codex receives your message and the context above.'
                : 'Only your message goes to Codex.'}
            </span>
            {!!chat.updated && !waiting && !deleting && (
              <button
                type="button"
                aria-label="Delete chat"
                title="Delete chat"
                onClick={() => confirm(true)}
              >
                <Trash2 size={14} />
              </button>
            )}
          </div>
          {deleting && (
            <div className="relay-delete">
              Delete this chat, its unsent message and all draft versions?
              <button className="btn" type="button" onClick={() => confirm(false)}>
                Cancel
              </button>
              <button
                className="btn"
                type="button"
                disabled={current.saving || current.removing || waiting}
                onClick={() => {
                  confirm(false)
                  void book.remove(current)
                }}
              >
                Confirm deletion
              </button>
            </div>
          )}
        </div>
        {active && <div ref={end} aria-hidden="true" />}
        {!active && shortcuts}
        {!active && children}
      </section>
      {turn !== undefined && <DraftDivider />}
      {turn !== undefined && (
        <WorkingDraft
          key={turn}
          turn={turn}
          text={saved?.text ?? chat.turns[turn].reply.text}
          original={chat.turns[turn].reply.text}
          versions={saved?.versions}
          selection={selection}
          saved={!!saved}
          saving={!!current.saving}
          temporary={!!current.temporary}
          blocked={waiting || !!current.removing}
          readOnly={!!current.removing}
          remaining={4000 - chat.draft.length - (chat.draft ? 2 : 0)}
          edit={(text, reason) => book.editDocument(turn, text, reason)}
          close={closeDraft}
          quote={(excerpt) => {
            book.type((chat.draft ? chat.draft + '\n\n' : '') + excerpt)
            requestAnimationFrame(() => {
              input.current?.focus()
              input.current?.setSelectionRange(4000, 4000)
            })
          }}
        />
      )}
    </div>
  )
}
