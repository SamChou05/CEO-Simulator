import { FileText, MessageSquare, Search } from 'lucide-react'
import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { Chat } from './chatStore'
import './chat-search.css'

type Props = { chats: Chat[]; active: string; open: (id: string, turn?: number) => void; close: () => void }

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const singleLine = (value: string) => value.trim().replace(/\s+/g, ' ')

function excerpt(value: string, source: 'Draft' | 'Message' | 'Reply' | 'File', query?: RegExp) {
  const text = singleLine(value)
  if (!text) return
  const match = query?.exec(text)
  if (query && !match) return

  const index = match?.index ?? 0
  const start = Math.max(0, index - 32)
  const end = Math.min(text.length, start + 140)
  const matchEnd = Math.min(end, index + (match?.[0].length ?? 0))
  return {
    source,
    before: (start ? '…' : '') + text.slice(start, index),
    match: text.slice(index, matchEnd),
    after: text.slice(matchEnd, end) + (end < text.length ? '…' : ''),
  }
}

function context(chat: Chat, query?: RegExp) {
  if (chat.file) {
    const match = (query && excerpt(chat.file.name, 'File', query)) ?? excerpt(chat.file.text, 'Draft', query)
    if (match) return match
  }
  const draft = excerpt(chat.draft, 'Draft', query)
  if (draft) return draft
  if (query) {
    for (const doc of chat.documents ?? []) {
      const found = excerpt(doc.text, 'Draft', query)
      if (found) return { ...found, turn: doc.turn }
    }
  }
  for (let i = chat.turns.length - 1; i >= 0; i--) {
    const { prompt, reply } = chat.turns[i]
    const found = query
      ? (excerpt(prompt, 'Message', query) ?? excerpt(reply.text, 'Reply', query))
      : (excerpt(reply.text, 'Reply') ?? excerpt(prompt, 'Message'))
    if (found) return found
  }
}

export function ChatSearch({ chats, active, open, close }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [selected, select] = useState<string>()
  const term = singleLine(query)
  const results = useMemo(() => {
    const pattern = term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu') : undefined
    return [...chats]
      .sort((a, b) => b.updated - a.updated)
      .flatMap((chat) => {
        const snippet = context(chat, pattern)
        return pattern && !snippet ? [] : [{ chat, snippet }]
      })
  }, [chats, term])
  const highlight = selected ?? results[0]?.chat.id
  const index = results.findIndex(({ chat }) => chat.id === highlight)
  const matched = results[index]?.chat.id

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    input.current?.focus()
    return () => modal.close()
  }, [])
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, term, matched])

  function choose(chatId: string) {
    const snippet = results.find(({ chat }) => chat.id === chatId)?.snippet
    open(chatId, snippet && 'turn' in snippet && typeof snippet.turn === 'number' ? snippet.turn : undefined)
  }

  return (
    <dialog
      ref={dialog}
      className="chat-search"
      aria-label="Search chats"
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close()
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <div className="chat-search-panel">
        <div className="chat-search-query">
          <Search size={19} aria-hidden="true" />
          <input
            ref={input}
            role="combobox"
            aria-label="Search chats"
            aria-controls={id}
            aria-expanded={results.length > 0}
            aria-autocomplete="list"
            aria-activedescendant={matched ? `${id}-${matched}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder="Search messages and drafts"
            maxLength={8000}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              select(undefined)
            }}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return
              if (event.key === 'Enter') {
                event.preventDefault()
                if (matched && !event.repeat) choose(matched)
              } else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                const next =
                  event.key === 'ArrowDown'
                    ? (index + 1) % results.length
                    : index < 1
                      ? results.length - 1
                      : index - 1
                select(results[next].chat.id)
              }
            }}
          />
          <button type="button" className="chat-search-close" aria-label="Close chat search" onClick={close}>
            <kbd aria-hidden="true">Esc</kbd>
          </button>
        </div>
        <div
          className="chat-search-results"
          ref={list}
          id={id}
          role="listbox"
          aria-label="Search results"
          hidden={!results.length}
        >
          {results.map(({ chat, snippet }) => {
            const date = new Date(chat.updated)
            const title =
              singleLine(chat.file?.name ?? chat.turns[0]?.prompt ?? chat.draft) || 'Untitled chat'
            return (
              <button
                key={chat.id}
                id={`${id}-${chat.id}`}
                role="option"
                type="button"
                tabIndex={-1}
                aria-selected={chat.id === matched}
                aria-current={chat.id === active ? 'page' : undefined}
                onClick={() => choose(chat.id)}
              >
                <span className="chat-search-icon" aria-hidden="true">
                  {chat.file ? <FileText size={16} /> : <MessageSquare size={16} />}
                </span>
                <span className="chat-search-copy">
                  <span className="chat-search-title">
                    <strong dir="auto">{title.length > 90 ? title.slice(0, 90) + '…' : title}</strong>
                    {chat.id === active && <small>Current</small>}
                    {(!!chat.draft.trim() || !!chat.source) && (
                      <small className="chat-search-draft">Draft</small>
                    )}
                  </span>
                  {snippet && (
                    <span className="chat-search-snippet">
                      {snippet.source} ·{' '}
                      <bdi>
                        {snippet.before}
                        {snippet.match && <mark>{snippet.match}</mark>}
                        {snippet.after}
                      </bdi>
                    </span>
                  )}
                </span>
                {Number.isFinite(date.getTime()) && (
                  <time dateTime={date.toISOString()}>{dateFormat.format(date)}</time>
                )}
              </button>
            )
          })}
        </div>
        {!results.length && (
          <p className="chat-search-empty" role="status">
            {chats.length ? 'No matching chats.' : 'No chats yet.'}
          </p>
        )}
        {results.length > 0 && (
          <div className="chat-search-footer">
            <span role="status">
              {results.length} {results.length === 1 ? 'chat' : 'chats'}
            </span>
            <span>
              <kbd aria-hidden="true">↑ ↓</kbd> Move <kbd aria-hidden="true">↵</kbd> Open
            </span>
          </div>
        )}
      </div>
    </dialog>
  )
}
