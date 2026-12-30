import { FileText, MessageSquare, Search } from 'lucide-react'
import { memo, useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Chat } from './chatStore'
import { DraftIcon, draftKind, draftLabels, type TodayDraft } from './ContinueWorking'
import { duplicateLabels } from './draftLabels'
import type { ResumableDraft } from './resumeDrafts'
import { titleLimit } from './workbench/model'
import './chat-search.css'

export type ConversationHit = { index: number; reply: boolean; text: string }

type Props = {
  chats: Chat[]
  drafts?: TodayDraft[]
  notice?: ReactNode
  openDraft: (draft: TodayDraft) => void
  active: string
  open: (id: string, target?: ResumableDraft['target'] | ConversationHit) => void
  close: () => void
}
type Result = { key: string; title: string; snippet?: ReturnType<typeof context> } & (
  { chat: Chat; draft?: never } | { draft: TodayDraft; chat?: never }
)

const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })
const singleLine = (value: string) => value.trim().replace(/\s+/g, ' ')
const chatTitle = (chat: Chat) =>
  singleLine(chat.file?.name ?? chat.turns[0]?.prompt ?? chat.draft) || 'Untitled chat'

// Similar prompts and filenames often differ only at the end.
function displayTitle(title: string) {
  if (title.length <= 112) return title
  const start = title
    .slice(0, 72)
    .replace(/[\ud800-\udbff]$/, '')
    .trimEnd()
  const end = title
    .slice(-36)
    .replace(/^[\udc00-\udfff]/, '')
    .trimStart()
  return start + '…' + end
}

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

type ChatMatch = NonNullable<ReturnType<typeof excerpt>> & {
  target?: 'file' | 'message' | number | ConversationHit
}

function context(chat: Chat, query?: RegExp): ChatMatch | undefined {
  if (chat.file) {
    const match = (query && excerpt(chat.file.name, 'File', query)) ?? excerpt(chat.file.text, 'Draft', query)
    if (match) return { ...match, target: 'file' }
  }
  const draft = excerpt(chat.draft, 'Draft', query)
  if (draft) return { ...draft, target: 'message' }
  if (query) {
    for (const doc of chat.documents ?? []) {
      const found = excerpt(doc.text, 'Draft', query)
      if (found) return { ...found, target: doc.turn }
    }
  }
  for (let i = chat.turns.length - 1; i >= 0; i--) {
    const { prompt, reply } = chat.turns[i]
    const found = query
      ? (excerpt(prompt, 'Message', query) ?? excerpt(reply.text, 'Reply', query))
      : (excerpt(reply.text, 'Reply') ?? excerpt(prompt, 'Message'))
    if (found && query)
      return { ...found, target: { index: i, reply: found.source === 'Reply', text: found.match } }
    if (found) return found
  }
}

// Count the rows that fit, since a wrapped title or preview changes each row's height.
function pageIndex(list: HTMLElement, index: number, step: 1 | -1) {
  const rows = list.children
  if (index < 0) return step === 1 ? 0 : rows.length - 1
  // Overlap pages by one row where possible, and always allow a single step.
  let remaining = list.clientHeight - rows[index].getBoundingClientRect().height
  let next = index
  while (rows[next + step]) {
    remaining -= rows[next + step].getBoundingClientRect().height
    if (remaining < 0 && next !== index) break
    next += step
  }
  return next
}

export function ChatSearch({ chats, drafts, active, open, openDraft, close, notice }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  const [query, setQuery] = useState('')
  const [selected, select] = useState<string>()
  const term = singleLine(query)
  const labels = useMemo(
    () =>
      drafts
        ? draftLabels(drafts)
        : duplicateLabels(
            chats.map((chat) => ({
              id: chat.id,
              title: displayTitle(chatTitle(chat)),
              updated: chat.updated,
            })),
          ),
    [chats, drafts],
  )
  const results = useMemo<Result[]>(() => {
    const pattern = term ? new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu') : undefined
    if (drafts) {
      const byId = new Map(chats.map((chat) => [chat.id, chat]))
      return drafts.flatMap<Result>((draft) => {
        const target = draft.target
        if (target === 'workspace') {
          if (
            pattern &&
            !pattern.test(singleLine([draft.workspace, draft.title, draftKind(draft)].join(' ')))
          )
            return []
          return [{ key: draft.id, draft, title: draft.title }]
        }
        if (target === 'routine' || target === 'app') {
          const snippet = excerpt(draft.text, 'Draft', pattern)
          return pattern && !snippet ? [] : [{ key: draft.id, draft, title: draft.title, snippet }]
        }
        const chat = byId.get(draft.chatId)
        if (!chat) return []
        const title =
          singleLine(
            typeof target === 'number'
              ? chat.turns[target].prompt
              : (chat.file?.name ?? chat.turns[0]?.prompt ?? chat.draft),
          ) || draft.title
        const snippet =
          excerpt(draft.text, 'Draft', pattern) ??
          (pattern && excerpt(title, target === 'file' ? 'File' : 'Message', pattern))
        return pattern && !snippet ? [] : [{ key: draft.id, draft, title, snippet }]
      })
    }
    return [...chats]
      .sort((a, b) => b.updated - a.updated)
      .flatMap((chat) => {
        const snippet = context(chat, pattern)
        const title = chatTitle(chat)
        // A background save can move the match between editors in the same chat.
        // Require a fresh choice before Enter can direct typing to another editor.
        const target = snippet?.target
        const key =
          chat.id +
          ':' +
          (typeof target === 'object' ? snippet?.source + ':' + target.index : (target ?? 'chat'))
        return pattern && !snippet ? [] : [{ key, chat, title, snippet }]
      })
  }, [chats, drafts, term])
  const highlight = selected ?? results[0]?.key
  const index = results.findIndex(({ key }) => key === highlight)
  const matched = results[index]?.key

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    input.current?.focus()
    return () => modal.close()
  }, [])
  // The first match is a keyboard selection too. Keep its identity through
  // background updates until the user types a new query or moves the selection.
  useLayoutEffect(() => {
    if (selected === undefined && matched) select(matched)
  }, [selected, matched])
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' })
  }, [index, term, matched])

  const choose = useCallback(
    ({ chat, draft, snippet }: Result) => {
      if (draft) openDraft(draft)
      else open(chat.id, snippet?.target)
    },
    [open, openDraft],
  )

  return (
    <dialog
      ref={dialog}
      className="chat-search"
      aria-label={drafts ? 'Drafts' : 'Search chats'}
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
            aria-label={drafts ? 'Search drafts' : 'Search chats'}
            aria-controls={id}
            aria-expanded={results.length > 0}
            aria-autocomplete="list"
            aria-activedescendant={matched ? `${id}-${matched}` : undefined}
            autoComplete="off"
            spellCheck={false}
            placeholder={drafts ? 'Search by title, workspace or draft text' : 'Search messages and drafts'}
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
                if (matched && !event.repeat) choose(results[index])
              } else if (
                results.length &&
                list.current &&
                (event.key === 'PageDown' || event.key === 'PageUp')
              ) {
                event.preventDefault()
                const next = pageIndex(list.current, index, event.key === 'PageDown' ? 1 : -1)
                select(results[next].key)
              } else if (results.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
                event.preventDefault()
                const next =
                  event.key === 'ArrowDown'
                    ? (index + 1) % results.length
                    : index < 1
                      ? results.length - 1
                      : index - 1
                select(results[next].key)
              }
            }}
          />
          <button
            type="button"
            className="chat-search-close"
            aria-label={drafts ? 'Close drafts' : 'Close chat search'}
            onClick={close}
          >
            <kbd aria-hidden="true">Esc</kbd>
          </button>
        </div>
        {notice}
        <div
          className="chat-search-results"
          ref={list}
          id={id}
          role="listbox"
          aria-label="Search results"
          hidden={!results.length}
        >
          {results.map((result) => (
            <SearchOption
              key={result.key}
              id={id}
              active={active}
              result={result}
              selected={result.key === matched}
              label={labels.get(result.chat?.id ?? result.key)}
              searching={!!term}
              choose={choose}
            />
          ))}
        </div>
        {!results.length && !notice && (
          <p className="chat-search-empty" role="status">
            {drafts
              ? drafts.length
                ? 'No matching drafts.'
                : 'No drafts yet.'
              : chats.length
                ? 'No matching chats.'
                : 'No chats yet.'}
          </p>
        )}
        {results.length > 0 && (
          <div className="chat-search-footer">
            <span role="status">
              {results.length}{' '}
              {drafts ? (results.length === 1 ? 'draft' : 'drafts') : results.length === 1 ? 'chat' : 'chats'}
            </span>
            {matched ? (
              <span>
                <kbd aria-hidden="true">↑ ↓</kbd> Move <kbd aria-hidden="true">↵</kbd> Open
              </span>
            ) : (
              <span role="status">Selection no longer available. Use ↑ or ↓ to choose another result.</span>
            )}
          </div>
        )}
      </div>
    </dialog>
  )
}

// Arrow keys only change the old and new selections. Keep date formatting,
// icons and previews for the rest of a large history out of that update.
const SearchOption = memo(function SearchOption({
  id,
  active,
  result,
  selected,
  label,
  searching,
  choose,
}: {
  id: string
  active: string
  result: Result
  selected: boolean
  label?: string
  searching: boolean
  choose: (result: Result) => void
}) {
  const { key, chat, draft, title, snippet } = result
  const date = new Date(draft ? draft.updated : chat.updated)
  const repeated = !searching && snippet?.source === 'Draft' && title === snippet.after
  return (
    <button
      id={`${id}-${key}`}
      role="option"
      type="button"
      tabIndex={-1}
      aria-selected={selected}
      aria-current={!draft && chat.id === active ? 'page' : undefined}
      onClick={() => choose(result)}
    >
      <span className="chat-search-icon" aria-hidden="true">
        {draft ? <DraftIcon {...draft} /> : chat.file ? <FileText size={16} /> : <MessageSquare size={16} />}
      </span>
      <span className="chat-search-copy">
        <span className="chat-search-title">
          <strong dir="auto">
            {draft?.target === 'workspace' && draft.kind === 'entry' && title.length <= titleLimit
              ? title
              : displayTitle(title)}
          </strong>
          {label && <small>{label}</small>}
          {!draft && chat.id === active && <small>Current</small>}
          {draft && (
            <small>
              {draftKind(draft)}
              {draft.attached ? ' · Attachment' : ''}
            </small>
          )}
          {!draft && (!!chat.draft.trim() || !!chat.source) && (
            <small className="chat-search-draft">Draft</small>
          )}
        </span>
        {draft?.target === 'workspace' && (
          <span className="chat-search-snippet" dir="auto">
            {draft.workspace}
          </span>
        )}
        {snippet && !repeated && (
          <span className="chat-search-snippet">
            {chat?.file && snippet.target === 'message' ? 'Message draft' : snippet.source} ·{' '}
            <bdi>
              {snippet.before}
              {snippet.match && <mark>{snippet.match}</mark>}
              {snippet.after}
            </bdi>
          </span>
        )}
      </span>
      {Number.isFinite(date.getTime()) && (
        <time dateTime={date.toISOString()} title={date.toLocaleString()}>
          {dateFormat.format(date)}
          {draft?.target === 'workspace' && (
            <span className="draft-time">
              {date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}
            </span>
          )}
        </time>
      )}
    </button>
  )
})
