import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowRight,
  ArrowUp,
  Check,
  Copy,
  FileText,
  FolderOpen,
  MessageSquare,
  Paperclip,
  PenLine,
  Search,
  Square,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { DesignAccount, type useDesignAccount } from '../design/DesignAccount'
import { Rich } from '../details/Rich'
import type { Reply, Chat } from './chatStore'
import type { SetupDraft } from './setupStore'
import { useChatBook } from './chatBook'
import { useMessageMemory } from '../memory/useMessageMemory'
import { chatRequest } from './chatRequest'
import {
  DraftIntro,
  PendingAttachment,
  ReviewAttachment,
  SentAttachment,
  type AttachmentReview,
} from './ChatAttachment'
import { OpenDraft } from './DraftFilesDialog'
import { DraftDivider } from './DraftDivider'
import { WorkingDraft } from './WorkingDraft'
import { useWorkspaceDrafts, type WorkspaceDraft } from './workspaceDrafts'
import type { CustomSpace } from '../desks/types'
import { ContinueWorking, type TodayDraft } from './ContinueWorking'
import { resumeDrafts, type ResumableDraft } from './resumeDrafts'
import { textRange } from '../textRange'
import { ChatSearch, type ConversationHit } from './ChatSearch'
import { ChatConnectionDialog, selectedConnection, type ChatConnection } from './ChatConnection'
import './relay-chat.css'

const Message = memo(Rich)

type Props = {
  openConnection: () => void
  connection?: ChatConnection
  focusAfterSetup: React.RefObject<boolean>
  sidebar: HTMLElement | null
  selection: ReturnType<typeof useDesignAccount>
  review: (reply: Reply) => void
  setups: SetupDraft[]
  visible: boolean
  customSpaces?: CustomSpace[]
  openWorkspaceDraft: (draft: WorkspaceDraft) => void
  recentSetup?: SetupDraft
  openSetup: (id: string) => void
  shortcuts: ReactNode
  children: ReactNode
}

function title(chat: Chat) {
  if (chat.file) return chat.file.name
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

export function RelayChat({
  openConnection,
  connection,
  focusAfterSetup,
  sidebar,
  selection,
  review,
  shortcuts,
  children,
  setups,
  visible,
  customSpaces,
  openWorkspaceDraft,
  recentSetup,
  openSetup,
}: Props) {
  const book = useChatBook()
  const workspace = useWorkspaceDrafts(customSpaces, visible)
  const { current, chats } = book
  const [deleting, confirm] = useState(false)
  const [connecting, connect] = useState(false)
  const backToMessage = useRef(false)
  const submitted = useRef<{
    thread: typeof current
    prompt: string
    start: number
    end: number
    direction: HTMLTextAreaElement['selectionDirection']
  }>(undefined)
  const status = connection && selectedConnection(connection, selection)
  const [search, find] = useState<'chats' | 'drafts'>()
  const [attachment, inspect] = useState<AttachmentReview>()
  const [opening, open] = useState<File[]>()
  // Forking a conflicting edit changes the persisted ID. Keep the live editor
  // mounted and its insertion point intact until a different thread is chosen.
  const editorKey = useMemo(() => current?.chat.id, [current])
  const lastFocus = useRef<HTMLElement | null>(null)
  const restoreAfterSearch = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (connecting || !backToMessage.current) return
    backToMessage.current = false
    if (visible) input.current?.focus()
  }, [connecting, visible])
  const pendingFocus = useRef<typeof current>(undefined)
  const pendingDraftFocus = useRef<typeof current>(undefined)
  // Chat storage opens asynchronously. Only offer initial focus once, and
  // yield to anyone who has already started navigating while it opened.
  const firstVisit = useRef(true)
  useLayoutEffect(() => {
    if (!firstVisit.current || (visible && !current)) return
    firstVisit.current = false
    const returning = focusAfterSetup.current
    focusAfterSetup.current = false
    if (
      visible &&
      current &&
      current.editor === undefined &&
      document.activeElement === document.body &&
      !document.querySelector('dialog[open]') &&
      input.current?.getClientRects().length &&
      !input.current.readOnly
    ) {
      if (returning) pendingFocus.current = current
      // During a workspace switch the previous slot can still have a size.
      // Yield to the incoming layout before focusing a blank chat or a
      // file conversation whose editor was explicitly closed in this tab.
      else if (
        (current.chat.updated === 0 || current.chat.file) &&
        (!input.current.closest('[data-workspace-host][data-slotted]') ||
          document.querySelector('[data-frame-pane][data-focused] [data-workspace-slot]'))
      ) {
        if (current.chat.file) pendingFocus.current = current
        else input.current.focus({ preventScroll: true })
      }
    }
  }, [current, visible, focusAfterSetup])
  // Move focus as the dialog closes. Waiting a frame can redirect an edit
  // back into the message after the user has already returned to the draft.
  useLayoutEffect(() => {
    // Selecting an already open draft does not remount its auto-focused textarea.
    if (pendingDraftFocus.current) {
      if (current === pendingDraftFocus.current)
        input.current
          ?.closest('.relay-pair')
          ?.querySelector<HTMLTextAreaElement>('.working-draft > textarea')
          ?.focus()
      pendingDraftFocus.current = undefined
    }
    if (!pendingFocus.current) return
    const target = pendingFocus.current
    pendingFocus.current = undefined
    if (target !== current || !input.current) return
    input.current.focus()
    const end = input.current.value.length
    input.current.setSelectionRange(end, end)
  })
  const end = useRef<HTMLDivElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const composer = useRef<HTMLDivElement>(null)
  const previousEditor = useRef<string>(undefined)
  const pendingReply = useRef<{ count: number; scrollTop: number }>(undefined)
  const chat = current?.chat
  const waiting = !!current?.job
  const memory = useMessageMemory('today', chat?.id ?? '', chat?.draft ?? '', selection.account)
  // The read-only composer is empty while the prompt appears in the
  // transcript. A failed or cancelled send must restore its insertion point.
  useLayoutEffect(() => {
    const cursor = submitted.current
    if (!cursor || (waiting && cursor.thread === current)) return
    submitted.current = undefined
    if (cursor.thread === current && chat?.draft === cursor.prompt)
      input.current?.setSelectionRange(cursor.start, cursor.end, cursor.direction)
  }, [current, waiting, chat?.draft])
  const { context, contextError } = useMemo(() => {
    try {
      return { context: chat ? chatRequest(chat, selection.account).history : [] }
    } catch (error) {
      return {
        context: [],
        contextError: error instanceof Error ? error.message : 'Could not prepare the message.',
      }
    }
  }, [chat?.turns, chat?.source, chat?.draft, selection.account])
  const active = !!chat?.turns.length || waiting || !!chat?.file
  const turn = current?.editor
  const pane = editorKey + ':' + turn
  const count = chat?.turns.length ?? 0
  useLayoutEffect(() => {
    const opening = previousEditor.current !== pane
    previousEditor.current = pane
    const pending = pendingReply.current
    pendingReply.current = undefined
    const stage = end.current?.closest<HTMLElement>('.desk-stage')
    const answer = transcript.current?.lastElementChild?.querySelector('.relay-answer')
    if (!opening && pending && count > pending.count && stage && answer && end.current) {
      // The reader may have scrolled back to an earlier exchange while Relay worked.
      if (stage.scrollTop < pending.scrollTop - 2) return
      // Keep a proposed workspace's review action visible, even after a long explanation.
      if (answer.querySelector('.relay-proposal')) {
        end.current.scrollIntoView({ block: 'nearest' })
        return
      }
      // Fit the whole reply when possible. For a long answer, stop at its first line.
      const view = stage.getBoundingClientRect()
      const start = answer.getBoundingClientRect().top - view.top - 16
      const bottom = end.current.getBoundingClientRect().bottom - view.bottom
      stage.scrollTop += Math.max(0, Math.min(start, bottom))
      return
    }
    if (opening && typeof turn === 'number') {
      const row = transcript.current?.children[turn]
      // On a short laptop the two editors can be a few pixels taller than
      // the stage. Keep the workspace controls if the reply already fits.
      if (stage && row && composer.current) {
        stage.scrollTop = 0
        if (row.getBoundingClientRect().bottom > composer.current.getBoundingClientRect().top)
          stage.scrollTop = row.getBoundingClientRect().top - stage.getBoundingClientRect().top
      }
    } else if (active) end.current?.scrollIntoView({ block: 'nearest' })
    if (waiting && stage) pendingReply.current = { count, scrollTop: stage.scrollTop }
  }, [pane, turn, count, waiting, active])
  const passage = useRef<ConversationHit>(undefined)
  useLayoutEffect(() => {
    const hit = passage.current
    passage.current = undefined
    if (!hit || search || !visible) return
    const row = transcript.current?.children[hit.index]
    const field = row?.querySelector<HTMLElement>(
      hit.reply ? '.relay-answer .rd-md' : '.relay-message > span:last-child',
    )
    const stage = field?.closest<HTMLElement>('.desk-stage')
    if (!field || !stage || !composer.current) return
    // Search also indexes Markdown syntax. When the literal is absent from the
    // rendered answer, show the right reply without highlighting unrelated text.
    const offset = field.textContent.indexOf(hit.text)
    const range = offset >= 0 ? textRange(field, offset, hit.text.length) : undefined
    const rect = range?.getBoundingClientRect() ?? field.getBoundingClientRect()
    const top = stage.getBoundingClientRect().top
    const height = composer.current.getBoundingClientRect().top - top
    stage.scrollTop += rect.top - top - Math.max(12, (height - rect.height) / 2)
    const code = range?.startContainer.parentElement?.closest('pre')
    if (code) code.scrollLeft += rect.left - code.getBoundingClientRect().left - 16
    if (!range || !CSS.highlights) return
    const mark = new Highlight(range)
    CSS.highlights.set('today-match', mark)
    return () => {
      if (CSS.highlights.get('today-match') === mark) CSS.highlights.delete('today-match')
    }
  }, [search, pane, visible])
  function choose(thread?: typeof current, target?: ResumableDraft['target']) {
    if (thread?.removing) return
    confirm(false)
    inspect(undefined)
    input.current?.setCustomValidity('')
    const selected = book.select(thread, typeof target === 'number' ? target : undefined)
    void book.refresh()
    if (target === 'message' || (target === undefined && !thread?.chat.file)) pendingFocus.current = selected
  }
  function openSearch(mode: 'chats' | 'drafts' = 'chats') {
    lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    void book.refresh()
    if (mode === 'drafts') workspace.refresh()
    find(mode)
  }
  function closeSearch() {
    restoreAfterSearch.current = true
    find(undefined)
  }
  useLayoutEffect(() => {
    if (search || !restoreAfterSearch.current) return
    restoreAfterSearch.current = false
    // The dialog normally returns focus itself. Fill in a missing target
    // synchronously, before Tab can move on to the next draft.
    if (visible && document.activeElement === document.body) lastFocus.current?.focus()
  }, [search, visible])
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
      if (key !== 'n' && key !== 'f' && key !== 'o') return
      e.preventDefault()
      if (key === 'n') choose()
      else if (key === 'o') open([])
      else openSearch()
    }
    function fileDrop(e: DragEvent) {
      if (!input.current?.getClientRects().length || !e.dataTransfer?.types.includes('Files')) return
      // Do not let a drop navigate away from an unsaved draft.
      e.preventDefault()
      if (e.type === 'drop' && !document.querySelector('dialog[open]')) open(Array.from(e.dataTransfer.files))
    }
    window.addEventListener('keydown', shortcut)
    window.addEventListener('dragover', fileDrop)
    window.addEventListener('drop', fileDrop)
    return () => {
      window.removeEventListener('keydown', shortcut)
      window.removeEventListener('dragover', fileDrop)
      window.removeEventListener('drop', fileDrop)
    }
  })
  if (!current || !chat) return <p role="status">Opening chats…</p>
  const needsConnection =
    current.error === 'Connect the Default Codex account to continue.' ||
    current.error === 'Connect the selected Codex account or choose another one.'
  const connectedAgain = needsConnection && status && !status.issue
  const showConnection = connection ? () => connect(true) : openConnection
  const home = !active && !chat.updated
  const newer = current.newer
  const available = chats.filter((t) => !t.removing).map((t) => t.newer ?? t)
  const draftCount = available.reduce(
    (total, { chat, job }) =>
      total +
      (chat.documents?.length ?? 0) +
      Number(!!chat.file) +
      Number(!job && !!(chat.draft.trim() || chat.source)),
    setups.length + workspace.drafts.length,
  )
  const drafts =
    home || search === 'drafts'
      ? [
          ...workspace.drafts,
          ...resumeDrafts(
            available.map(({ chat, job }) => (job ? { ...chat, draft: '', source: undefined } : chat)),
            setups,
          ),
        ].sort((a, b) => b.updated - a.updated)
      : []
  function openDraft(draft: TodayDraft) {
    if (draft.target !== 'workspace') return openResult(draft.chatId, draft.target)
    find(undefined)
    openWorkspaceDraft(draft)
  }
  function openResult(id: string, target?: ResumableDraft['target'] | ConversationHit) {
    if (target === 'app' || target === 'routine') {
      find(undefined)
      openSetup(id)
      return
    }
    const thread = available.find((t) => t.chat.id === id)
    if (thread) {
      find(undefined)
      if (typeof target === 'object') {
        passage.current = target
        choose(thread, 'message')
      } else {
        if (target === 'file' || typeof target === 'number') pendingDraftFocus.current = thread
        choose(thread, target)
      }
    }
  }
  const unavailable = workspace.unavailable && (
    <p className="draft-read-warning" role="status">
      Some workspace drafts couldn’t be loaded.{' '}
      <button className="link" type="button" onClick={workspace.refresh}>
        Try again
      </button>
    </p>
  )
  const blocked = waiting || !!current.removing
  function focusMessage() {
    pendingFocus.current = current
  }
  const saved = turn === 'file' ? chat.file : chat.documents?.find((d) => d.turn === turn)
  const original = typeof turn === 'number' ? chat.turns[turn].reply.text : chat.file?.original
  // A pending copy can outlive the editor it came from. Compare with that
  // exact document even when another reply is open. Older copies lack IDs.
  const attachmentDraft = (origin: number | 'file' | undefined) => {
    return origin === 'file'
      ? chat.file?.text
      : origin !== undefined
        ? (chat.documents?.find((d) => d.turn === origin)?.text ?? chat.turns[origin]?.reply.text)
        : turn !== undefined
          ? (saved?.text ?? original)
          : (chat.file?.text ?? (chat.documents?.length === 1 ? chat.documents[0].text : undefined))
  }
  const remaining = 4000 - chat.draft.length - (chat.draft ? 2 : 0)
  function quote(excerpt: string) {
    if (waiting || current?.removing || !chat || excerpt.length > remaining) return
    book.type((chat.draft ? chat.draft + '\n\n' : '') + excerpt)
    focusMessage()
  }
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'
  function closeDraft() {
    book.showEditor()
    focusMessage()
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
        {connecting && connection && status && (
          <ChatConnectionDialog
            connection={connection}
            status={status}
            name={selection.label}
            multiple={!selection.single}
            close={(advanced) => {
              backToMessage.current = !advanced
              connect(false)
              if (advanced) openConnection()
            }}
          />
        )}
        {attachment && (
          <ReviewAttachment
            info={attachment}
            draft={attachmentDraft(attachment.source.origin)}
            disabled={blocked}
            replacing={!!chat.source}
            close={() => inspect(undefined)}
            attach={(source) => {
              if (book.attach(source)) {
                inspect(undefined)
                focusMessage()
              }
            }}
          />
        )}
        {opening && (
          <OpenDraft
            files={opening}
            close={() => open(undefined)}
            start={({ name, text }) => {
              confirm(false)
              input.current?.setCustomValidity('')
              book.openFile(name, text)
              open(undefined)
            }}
          />
        )}
        {search && (
          <ChatSearch
            chats={available.map((t) => t.chat)}
            drafts={search === 'drafts' ? drafts : undefined}
            active={newer ? '' : chat.id}
            close={closeSearch}
            open={openResult}
            openDraft={openDraft}
            notice={search === 'drafts' && unavailable}
          />
        )}
        {sidebar &&
          createPortal(
            <nav className="relay-history" aria-label="Chat history">
              <div>
                {add}
                <button type="button" aria-label="Open file" onClick={() => open([])}>
                  <FolderOpen size={15} /> Open file <kbd aria-hidden="true">{mod}O</kbd>
                </button>
                <button type="button" aria-label="Search chats" onClick={() => openSearch()}>
                  <Search size={15} /> Search chats <kbd aria-hidden="true">{mod}F</kbd>
                </button>
                {draftCount > 0 && (
                  <button type="button" aria-label="Drafts" onClick={() => openSearch('drafts')}>
                    <PenLine size={15} /> Drafts <small>{draftCount}</small>
                  </button>
                )}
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
                  {t.chat.file ? <FileText size={14} /> : <MessageSquare size={14} />}
                  <span>{title(t.chat)}</span>
                  {t.job ? <small>Working</small> : (t.chat.draft || t.chat.source) && <small>Draft</small>}
                </button>
              ))}
            </nav>,
            sidebar,
          )}
        <div className="relay-mobile-history">
          {add}
          <button type="button" aria-label="Open file" title="Open file" onClick={() => open([])}>
            <FolderOpen size={15} />
          </button>
          <button type="button" aria-label="Search chats" onClick={() => openSearch()}>
            <Search size={15} />
          </button>
          {draftCount > 0 && (
            <button
              type="button"
              className={setups.length ? 'setup-shortcut' : 'drafts-shortcut'}
              aria-label="Drafts"
              title="Drafts"
              onClick={() => openSearch('drafts')}
            >
              <PenLine size={15} />
            </button>
          )}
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
        {!home && recentSetup && (
          <div className="relay-pending">
            <span>{recentSetup.setup.appName || recentSetup.setup.routine?.name || 'Unfinished setup'}</span>
            <button type="button" className="btn" onClick={() => openSetup(recentSetup.id)}>
              Resume setup
            </button>
          </div>
        )}
        {book.unavailable && (
          <div role="alert" className="desk-error">
            Chat history unavailable. Keep a copy before leaving.{' '}
            <button type="button" className="link" onClick={book.refresh}>
              Retry
            </button>
          </div>
        )}
        {chat.file && turn !== 'file' && (
          <button className="relay-file-link btn" type="button" onClick={() => book.showEditor('file')}>
            <FileText size={15} /> <span>Open draft · {chat.file.name}</span>
          </button>
        )}
        {chat.file && !chat.turns.length && !waiting && (
          <DraftIntro
            text={chat.file.text}
            attached={!!chat.source}
            empty={!chat.draft}
            remaining={remaining}
            blocked={blocked}
            review={inspect}
            quote={quote}
          />
        )}
        {!active && <h2>What are you working on?</h2>}
        {active && (
          <div
            className="relay-transcript"
            ref={transcript}
            aria-label="Conversation"
            role="log"
            onFocus={({ target }) => {
              // Native Tab scrolling doesn't account for the sticky composer.
              if (!target.matches(':focus-visible') || !composer.current) return
              if (target.getBoundingClientRect().bottom + 20 > composer.current.getBoundingClientRect().top)
                target.scrollIntoView({ block: 'start', inline: 'nearest' })
            }}
          >
            {chat.turns.map(({ prompt, reply, source }, index) => (
              <article key={chat.id + ':' + index}>
                <div className="relay-message">
                  {source && <SentAttachment source={source} review={inspect} />}
                  <span>{prompt}</span>
                </div>
                <Answer
                  reply={reply}
                  review={review}
                  edit={() => book.showEditor(index)}
                  editing={index === turn}
                  hasDraft={
                    !!chat.documents?.some((d) => d.turn === index) && !current.temporary && !current.saving
                  }
                />
              </article>
            ))}
            {waiting && (
              <>
                <div className="relay-message">
                  {chat.source && (
                    <span className="relay-sending-attachment">
                      <Paperclip size={13} /> With attachment
                    </span>
                  )}
                  {chat.draft}
                </div>
                <div className="relay-wait" role="status">
                  <img width={20} src="/relay.svg" alt="" />
                  Relay is working…
                </div>
              </>
            )}
          </div>
        )}
        <div className="relay-compose" ref={composer}>
          {contextError && (
            <div role="alert" className="desk-error">
              {contextError}
            </div>
          )}
          {connectedAgain && <div role="status">Message not sent. Press Send when you’re ready.</div>}
          {current.error && !connectedAgain && (
            <div role="alert" className="desk-error">
              <div>{current.error}</div>
              {needsConnection && (
                <div className="chat-connection">
                  <span>
                    After connecting, press Send to try again.
                    {!current.temporary &&
                      !current.saving &&
                      ' After a restart, find your message in Drafts.'}
                  </span>
                  <button type="button" className="btn" onClick={showConnection}>
                    Connection settings <ArrowRight size={14} />
                  </button>
                </div>
              )}
            </div>
          )}
          {newer && (
            <div role="status" className="chat-connection">
              <span>Another window saved a newer version. Editing here creates a separate copy.</span>
              <button className="btn" type="button" onClick={() => choose(newer, turn)}>
                Open latest
              </button>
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
              if (contextError || waiting || !chat.draft.trim()) return
              const field = input.current
              if (field)
                submitted.current = {
                  thread: current,
                  prompt: chat.draft,
                  start: field.selectionStart,
                  end: field.selectionEnd,
                  direction: field.selectionDirection,
                }
              void book.send(current, selection.account, memory.take())
            }}
          >
            {chat.source && !waiting && (
              <PendingAttachment
                source={chat.source}
                draft={attachmentDraft(chat.source.origin)}
                review={inspect}
                remove={() => {
                  if (book.attach()) focusMessage()
                }}
              />
            )}
            <textarea
              ref={input}
              rows={active ? 2 : 3}
              aria-label="Message Relay"
              maxLength={4000}
              placeholder={
                waiting
                  ? 'Waiting for Relay…'
                  : chat.source
                    ? 'Ask about the attachment…'
                    : chat.file && !chat.turns.length
                      ? 'Ask a question or attach a passage…'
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
              {status?.issue && !current.error && !waiting ? (
                <button
                  type="button"
                  className="relay-provider chat-offline"
                  aria-label="Connection settings"
                  aria-description={status.issue}
                  title="Connection settings"
                  onClick={showConnection}
                >
                  <img src="/relay.svg" width={16} alt="" />
                  {status.issue} <ArrowRight size={13} />
                </button>
              ) : (
                <span className="relay-provider">
                  <img src="/relay.svg" width={16} alt="" />
                  Codex
                </span>
              )}
              <DesignAccount selection={selection} disabled={waiting} />
              {!waiting && !!chat.draft.trim() && memory.picker}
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
                  disabled={!chat.draft.trim() || current.removing || !!contextError}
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
              {chat.source
                ? context.length
                  ? 'Codex receives your message, attachment and context.'
                  : 'Codex receives your message and attachment.'
                : context.length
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
              Delete this chat, its attachments, unsent message and all draft versions?{' '}
              {chat.file && 'The original file on disk will stay untouched.'}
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
        {home && <ContinueWorking drafts={drafts} browse={() => openSearch('drafts')} open={openDraft} />}
        {search !== 'drafts' && unavailable}
        {!active && children}
      </section>
      {turn !== undefined && <DraftDivider />}
      {turn !== undefined && original !== undefined && (
        <WorkingDraft
          key={pane}
          turn={turn}
          fileName={turn === 'file' ? chat.file?.name : undefined}
          text={saved?.text ?? original}
          original={original}
          versions={saved?.versions}
          pending={saved?.review}
          selection={selection}
          saved={!!saved}
          saving={!!current.saving}
          temporary={!!current.temporary}
          retry={() => void book.save(current)}
          blocked={blocked}
          attach={(source) => inspect({ source, mode: 'attach' })}
          readOnly={!!current.removing}
          remaining={remaining}
          edit={(text, reason, pending) => book.editDocument(turn, text, reason, pending)}
          close={closeDraft}
          quote={quote}
        />
      )}
    </div>
  )
}
