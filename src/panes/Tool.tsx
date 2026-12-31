import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type FormEvent,
  type MouseEvent,
} from 'react'
import { ArrowUpRight, Copy, ExternalLink, RefreshCw, Send } from 'lucide-react'
import { onDemand } from '../onDemand'
import { useMessageMemory } from '../memory/useMessageMemory'
import { deskRequest } from '../desks/data'
import { deskNames, stageNames, type Destination, type DeskItem, type Space } from '../desks/types'
import { DesignAccount, useDesignAccount } from '../design/DesignAccount'
import { chatRequest } from '../routines/chatRequest'
import type { Exchange } from '../routines/chatStore'
import type { Account } from '../types'
import type { Content, Message, Tab } from './model'
import { useChatJob } from './chatJobs'
import type { usePaneContents } from './usePaneContents'
import './tools.css'

type ToolProps = {
  project?: string
  space: string
  tab: Tab
  content: Content
  change: (
    patch: Partial<Pick<Content, 'text' | 'url' | 'messages'>>,
    expected?: Pick<Content, 'revision' | 'url'>,
  ) => boolean | void
  chatStore?: ReturnType<typeof usePaneContents>['chatStore']
  accounts?: Account[]
  usePanes?: (text: string) => void
  navigate: (space: Destination) => void
}

const ConnectedPane = onDemand(() => import('../integrations/ConnectedPane'), 'Opening connected app…')
const AppPane = onDemand(() => import('./AppPane'), 'Opening app…')
const CodingPane = onDemand(() => import('./CodingPane'), 'Opening Coding…')
const promptLimit = 4000
const replyLimit = 8000
const documentLimit = 100_000
const messageLimit = 1000
const workspaceId = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const credentials =
  /^(?:token|(?:access|refresh|id|oauth)[_-]?token|api[_-]?key|password|client[_-]?secret|credential|x-amz-signature)$/i

export default function Tool(props: ToolProps) {
  if (props.content.tab !== props.tab.id)
    return (
      <p className="pane-tool pane-tool-message" role="status">
        Opening tab…
      </p>
    )
  return (
    <ToolView
      key={JSON.stringify([props.space, props.tab.id, props.tab.threadId, props.tab.kind])}
      {...props}
    />
  )
}

// Native maxLength can silently truncate a paste. Reject the whole edit so
// the user can split it up without replacing any existing selection.
function Editor({
  limit,
  edit,
  ...props
}: ComponentProps<'textarea'> & {
  limit: number
  edit: (value: string) => void
}) {
  const [overflow, warn] = useState(false)
  return (
    <>
      <textarea
        {...props}
        onPaste={(event) => {
          const { value, selectionStart, selectionEnd } = event.currentTarget
          const pasted = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n')
          if (value.length - (selectionEnd - selectionStart) + pasted.length > limit) {
            event.preventDefault()
            warn(true)
          }
        }}
        onChange={(event) => {
          const value = event.target.value
          warn(value.length > limit)
          if (value.length <= limit) edit(value)
        }}
      />
      {overflow && (
        <p role="alert">
          That edit exceeds the {limit.toLocaleString()} character limit. Your existing text is unchanged.
        </p>
      )}
    </>
  )
}

function ToolView(props: ToolProps) {
  const { space, tab, content, change, navigate } = props
  switch (tab.kind) {
    case 'document':
      return (
        <section className="pane-tool pane-tool-document" aria-label="Document">
          <Editor
            aria-label="Document text"
            placeholder="Start writing…"
            limit={documentLimit}
            value={content.text}
            edit={(text) => change({ text })}
          />
        </section>
      )
    case 'chat':
      return <PaneChat {...props} />
    case 'browser':
      return <Bookmark content={content} change={change} connected={false} />
    case 'connected':
      return (
        <ConnectedPane space={space}>
          <Bookmark content={content} change={change} connected />
        </ConnectedPane>
      )
    case 'dashboard':
      return <Dashboard space={space} navigate={navigate} />
    case 'coding':
      return <CodingPane tabId={tab.id} navigate={navigate} />
    case 'app':
      return <AppPane space={space} tabId={tab.id} accounts={props.accounts} navigate={navigate} />
    case 'workspace':
      return null
  }
}

function messageText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' && !!value.trim() && value.length <= limit && !/[\0\ud800-\udfff]/u.test(value)
  )
}

function recentTurns(messages: Message[]) {
  const turns: Exchange[] = []
  for (let i = messages.length - 1; i > 0 && turns.length < 6; i--) {
    const answer = messages[i]
    if (answer.role !== 'assistant') continue
    const question = messages[--i]
    if (
      question.role !== 'user' ||
      !messageText(question.text, promptLimit) ||
      !messageText(answer.text, replyLimit)
    )
      break
    turns.unshift({
      prompt: question.text,
      reply: { text: answer.text, kind: 'answer', name: '', fields: [], instructions: '' },
    })
  }
  return turns
}

function sameMessages(a: Message[], b: Message[]) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function retrying(messages: Message[], prompt: string) {
  const last = messages.at(-1)
  return last?.role === 'user' && last.text === prompt
}

function hasRoom(messages: Message[], prompt: string) {
  return messages.length + (retrying(messages, prompt) ? 1 : 2) <= messageLimit
}

function PaneChat({
  project,
  space,
  tab,
  content,
  change,
  accounts,
  chatStore,
  usePanes: openScope,
}: ToolProps) {
  const id = useId()
  const selection = useDesignAccount(space, accounts)
  const memory = useMessageMemory(space, tab.id, content.text, selection.account)
  const latest = useRef({ content, change })
  const job = useChatJob(space, tab, chatStore?.refresh)
  const compose = useRef<HTMLTextAreaElement>(null)
  const transcript = useRef<HTMLOListElement>(null)
  const busy = job.phase
  const full = !hasRoom(content.messages, content.text)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  useLayoutEffect(() => {
    latest.current = { content, change }
  }, [content, change])

  // Standalone editors have no durable session to receive a late reply.
  useLayoutEffect(() => (chatStore ? undefined : job.cancel), [chatStore])

  useLayoutEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight
  }, [content.messages.length])

  async function send(event: FormEvent) {
    event.preventDefault()
    const { tab: owner, text: prompt, messages } = content
    if (
      owner !== tab.id ||
      selection.problem ||
      busy ||
      job.remote ||
      !messageText(prompt, promptLimit) ||
      !hasRoom(messages, prompt)
    )
      return
    setError('')
    setStatus('')
    try {
      const body = chatRequest(
        { id: tab.threadId ?? tab.id, updated: 0, draft: prompt, turns: recentTurns(messages) },
        selection.account,
      )
      const remembered = memory.take()
      // Send is about to unmount. Hand the keyboard back now, before the
      // storage checks, so typing replaces the prompt while it is still visible.
      compose.current?.focus()
      compose.current?.select()
      const submitted: Message[] = retrying(messages, prompt)
        ? messages
        : [...messages, { role: 'user', text: prompt }]
      await job.run(submitted, async (request) => {
        const { signal } = request.controller
        const release = chatStore?.retain()
        try {
          const prior = chatStore ? await chatStore.checkpoint(owner) : latest.current.content
          if (signal.aborted) return
          if (
            !prior ||
            (!request.edited && prior.text !== prompt) ||
            !sameMessages(prior.messages, request.edited ? submitted : messages)
          )
            throw new Error('This chat changed. Review the message before sending again.')
          if (!request.edited && submitted !== messages) latest.current.change({ messages: submitted })
          job.waiting()
          // Do not contact the provider until the submitted prompt is durable.
          const saved = chatStore ? await chatStore.checkpoint(owner) : undefined
          if (signal.aborted) return
          if (chatStore && (!saved || !sameMessages(saved.messages, submitted)))
            throw new Error('The saved conversation changed. Check the chat and try again.')
          const { result } = await deskRequest(
            '/routine-assist',
            remembered ? { ...body, memory: remembered } : body,
            signal,
            space,
            project,
          )
          if (signal.aborted) return
          if (!messageText(result?.text, replyLimit)) throw new Error('Codex returned no readable answer.')
          const current = chatStore ? await chatStore.checkpoint(owner) : latest.current.content
          if (signal.aborted) return
          if (!current || current.tab !== owner || !sameMessages(current.messages, submitted)) {
            throw new Error(
              'This conversation changed while Codex was answering. Review the latest messages before sending again.',
            )
          }
          // A new draft in a detached window may have identical text. Only
          // clear a prompt whose committed revision has never advanced.
          const clear =
            !request.edited && current.text === prompt && (!saved || current.revision === saved.revision)
          latest.current.change({
            messages: [...submitted, { role: 'assistant', text: result.text }],
            ...(clear ? { text: '' } : {}),
          })
          if (chatStore) await chatStore.checkpoint(owner)
          if (!signal.aborted) setStatus('Answer received.')
        } finally {
          release?.()
        }
      })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not reach Codex.')
    }
  }

  function cancel(event: MouseEvent<HTMLButtonElement>) {
    // Completing cancellation replaces this control with a submit button.
    event.preventDefault()
    job.cancel()
    setStatus('Request canceled. Your message remains in this chat.')
    compose.current?.focus()
  }

  return (
    <section className="pane-tool pane-tool-chat" aria-label="Relay chat">
      <ol className="pane-tool-transcript" aria-label="Chat messages" ref={transcript}>
        {content.messages.map(({ role, text }, index) => (
          <li key={index} data-role={role}>
            <strong>{role === 'user' ? 'You' : 'Relay'}</strong>
            <p>{text}</p>
            {role === 'user' &&
              content.messages[index + 1]?.role !== 'assistant' &&
              !((busy || job.remote) && index === content.messages.length - 1) && (
                <small>No reply received</small>
              )}
          </li>
        ))}
      </ol>
      <form className="pane-tool-compose" aria-label="Send a chat message" onSubmit={send}>
        <Editor
          ref={compose}
          rows={3}
          aria-label="Message"
          aria-describedby={id + '-chat-scope'}
          placeholder="Message Relay…"
          limit={promptLimit}
          value={busy === 'waiting' && retrying(content.messages, content.text) ? '' : content.text}
          edit={(text) => {
            const outgoing = job.edit()
            // During the initial check the selected prompt is still only a draft.
            // Save it with its replacement so even an immediate cancel keeps both.
            if (
              outgoing &&
              sameMessages(outgoing, [...content.messages, { role: 'user', text: content.text }]) &&
              change({ text, messages: outgoing }, content) !== false
            )
              return
            change({ text })
          }}
        />
        <p id={id + '-chat-scope'} className="pane-tool-note">
          Sending shares this message and up to six exchanges from this chat with Codex.
        </p>
        <div className="pane-tool-actions">
          <DesignAccount selection={selection} disabled={!!busy || job.remote} />
          {busy ? (
            <button key="cancel" className="btn" type="button" onClick={cancel}>
              Cancel request
            </button>
          ) : (
            <button
              key="send"
              className="btn primary"
              type="submit"
              disabled={job.remote || full || !!selection.problem || !messageText(content.text, promptLimit)}
            >
              <Send size={14} aria-hidden="true" /> Send
            </button>
          )}
          {!busy && !job.remote && (
            <>
              {openScope && (
                <button
                  type="button"
                  className="btn"
                  title="Copy your draft into Ask across panes and choose what to share"
                  onClick={() => openScope(content.text)}
                >
                  Use panes
                </button>
              )}
              {content.text.trim() && memory.picker}
            </>
          )}
        </div>
        {!busy && full && (
          <p role="alert">
            This chat has no room for another exchange. Open a new chat to continue. Your draft stays here.
          </p>
        )}
        {selection.problem && <p className="pane-tool-note">{selection.problem} · Codex account</p>}
        {error && <p role="alert">{error}</p>}
        {(busy || job.remote || status) && (
          <p className="pane-tool-note" role="status">
            {busy ? 'Waiting for Codex…' : job.remote ? 'Waiting for Codex in another window…' : status}
          </p>
        )}
      </form>
    </section>
  )
}

function externalAddress(value: string) {
  const text = value.trim()
  if (!/^https?:\/\//i.test(text) || /[\p{Cc}\\]/u.test(text)) return
  try {
    const url = new URL(text)
    if (!url.hostname || url.username || url.password) return
    const fragment = new URLSearchParams(url.hash.slice(1))
    if ([...url.searchParams.keys(), ...fragment.keys()].some((key) => credentials.test(key))) return
    return url
  } catch {}
}

function Bookmark({
  content,
  change,
  connected,
}: Pick<ToolProps, 'content' | 'change'> & { connected: boolean }) {
  const id = useId()
  const addressInput = useRef<HTMLInputElement>(null)
  const [edit, setEdit] = useState<{ value: string; base: string }>()
  const [copyStatus, setCopyStatus] = useState('')
  const address = edit?.value ?? content.url
  const conflict = edit && edit.base !== content.url && edit.value !== content.url
  const destination = externalAddress(address)
  const saved = externalAddress(content.url)
  const bookmark = destination && !destination.search && !destination.hash ? destination.href : undefined
  const savedAddress = saved && !saved.search && !saved.hash ? saved.href : undefined
  const handlers = (
    window as Window & { webkit?: { messageHandlers?: { saveDraft?: object; closePane?: object } } }
  ).webkit?.messageHandlers
  const native = !!(handlers?.saveDraft || handlers?.closePane)

  useEffect(() => {
    setCopyStatus('')
    setEdit((current) => (current?.value === content.url ? undefined : current))
  }, [content.url])

  function useSavedAddress() {
    setEdit(undefined)
    setCopyStatus('')
    addressInput.current?.focus()
  }

  function selectAddress() {
    addressInput.current?.focus()
    addressInput.current?.select()
  }

  async function copyLink() {
    if (!destination) return
    if (native) {
      selectAddress()
      try {
        if (document.execCommand('copy')) {
          setCopyStatus('Link copied.')
          return
        }
      } catch {}
    }
    try {
      await navigator.clipboard.writeText(destination.href)
      setCopyStatus('Link copied.')
    } catch {
      selectAddress()
      setCopyStatus('Link selected. Use your keyboard copy shortcut.')
    }
  }

  return (
    <section
      className="pane-tool pane-tool-card"
      aria-label={connected ? 'Connected app link' : 'Browser bookmark'}
    >
      <h2>{connected ? 'Connected app' : 'Browser'}</h2>
      <p className="pane-tool-note">
        {connected
          ? 'Open a link to your app. Sign in, read and edit in your browser.'
          : 'Preview the address and open it in your browser.'}
      </p>
      {native && (
        <p className="pane-tool-note">In Relay for Mac, copy the link and paste it into your browser.</p>
      )}
      <form
        className="pane-tool-fields"
        onSubmit={(event) => {
          event.preventDefault()
          if (conflict || !bookmark || bookmark === savedAddress) return
          if (change({ url: bookmark }, content) !== false) setEdit(undefined)
        }}
      >
        <label htmlFor={id}>{connected ? 'App URL' : 'Website URL'}</label>
        <input
          ref={addressInput}
          id={id}
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          value={address}
          placeholder="https://"
          onChange={(event) => {
            const value = event.target.value
            setEdit(value === content.url ? undefined : { value, base: edit?.base ?? content.url })
            setCopyStatus('')
          }}
        />
        {destination ? (
          <div className="pane-tool-url">
            <strong>{destination.host}</strong>
            <span dir="ltr">{destination.pathname}</span>
          </div>
        ) : address.trim() ? (
          <p className="pane-tool-note">Enter an HTTP or HTTPS address without embedded credentials.</p>
        ) : null}
        {destination && !bookmark && (
          <p className="pane-tool-note">Bookmarks use addresses without queries or fragments.</p>
        )}
        <div className="pane-tool-actions">
          {destination && !native && (
            <a className="btn primary" href={destination.href} target="_blank" rel="noopener noreferrer">
              Open in browser <ExternalLink size={14} aria-hidden="true" />
            </a>
          )}
          {destination && (
            <button className={native ? 'btn primary' : 'btn'} type="button" onClick={copyLink}>
              <Copy size={14} aria-hidden="true" /> Copy link
            </button>
          )}
          {conflict ? (
            <>
              <p role="alert">
                {savedAddress
                  ? 'Another window saved ' + savedAddress
                  : 'Another window removed this bookmark.'}{' '}
                Your address is still in the field.
              </p>
              <button type="button" className="btn" onClick={useSavedAddress}>
                {savedAddress ? 'Use saved address' : 'Clear address'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setEdit({ value: address, base: content.url })
                  addressInput.current?.focus()
                }}
              >
                Keep editing my address
              </button>
            </>
          ) : (
            <button className="btn" type="submit" disabled={!bookmark || bookmark === savedAddress}>
              {bookmark && bookmark === savedAddress ? 'Bookmarked' : 'Save bookmark'}
            </button>
          )}
          {edit && savedAddress && !conflict && (
            <button type="button" className="btn" onClick={useSavedAddress}>
              Revert address
            </button>
          )}
          {!edit && savedAddress && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                change({ url: '' }, content)
                setCopyStatus('')
              }}
            >
              Remove bookmark
            </button>
          )}
        </div>
        {copyStatus && (
          <p className="pane-tool-note" role="status">
            {copyStatus}
          </p>
        )}
      </form>
    </section>
  )
}

type Summary = { title: string; counts: [string, number][]; recent: { id: string; title: string }[] }

function recentRecords(items: unknown[]) {
  return items
    .filter(
      (item): item is Pick<DeskItem, 'id' | 'title'> =>
        !!item &&
        typeof item === 'object' &&
        'id' in item &&
        typeof item.id === 'string' &&
        'title' in item &&
        typeof item.title === 'string',
    )
    .slice(0, 5)
    .map(({ id, title }) => ({ id, title }))
}

function deskSummary(space: Space, items: unknown): Summary {
  if (!Array.isArray(items)) throw Error('Dashboard data is unavailable.')
  const current = (items as DeskItem[]).filter(
    (item) => item && !item.archived && typeof item.title === 'string',
  )
  return {
    title: deskNames[space],
    counts: Object.entries(stageNames[space]).map(([id, name]) => [
      name,
      current.filter(({ stage }) => stage === id).length,
    ]),
    recent: recentRecords(current.sort((a, b) => b.updatedAt - a.updatedAt)),
  }
}

async function readDashboard(space: string, signal: AbortSignal): Promise<Summary[]> {
  if (workspaceId.test(space)) {
    const { result } = await deskRequest('/routines', { action: 'open', space }, signal)
    if (!result) return []
    if (!Array.isArray(result.entries) || typeof result.routine?.name !== 'string')
      throw Error('Dashboard data is unavailable.')
    return [
      {
        title: result.routine.name,
        counts: [['Saved entries', result.entries.length]],
        recent: recentRecords(result.entries),
      },
    ]
  }
  const data = await deskRequest('', undefined, signal)
  if (space === 'content' || space === 'operations') return [deskSummary(space, data[space])]
  return [deskSummary('content', data.content), deskSummary('operations', data.operations)]
}

function Dashboard({ space, navigate }: Pick<ToolProps, 'space' | 'navigate'>) {
  const supported =
    space === 'today' || space === 'content' || space === 'operations' || workspaceId.test(space)
  const [attempt, retry] = useState(0)
  const [summaries, setSummaries] = useState<Summary[]>()
  const [loading, setLoading] = useState(supported)
  const [error, setError] = useState(false)

  useEffect(() => {
    if (!supported) return
    const job = new AbortController()
    setLoading(true)
    setError(false)
    void readDashboard(space, job.signal)
      .then((rows) => {
        if (!job.signal.aborted) setSummaries(rows)
      })
      .catch(() => {
        if (!job.signal.aborted) setError(true)
      })
      .finally(() => {
        if (!job.signal.aborted) setLoading(false)
      })
    return () => job.abort()
  }, [space, supported, attempt])

  return (
    <section className="pane-tool pane-tool-card" aria-label="Workspace dashboard">
      <header className="pane-tool-heading">
        <h2>Workspace dashboard</h2>
        {supported && (
          <button className="btn" type="button" disabled={loading} onClick={() => retry((n) => n + 1)}>
            <RefreshCw size={14} aria-hidden="true" /> Refresh dashboard
          </button>
        )}
      </header>
      {!supported && (
        <>
          <p className="pane-tool-note">View project activity in Coding.</p>
          <LaunchButton space="coding" navigate={navigate} />
        </>
      )}
      {loading && (
        <p className="pane-tool-note" role="status">
          Loading saved activity…
        </p>
      )}
      {error && (
        <p role="alert">
          {summaries ? 'Refresh failed. Showing the last loaded activity.' : 'Could not load saved activity.'}
        </p>
      )}
      {summaries?.length === 0 && (
        <p className="pane-tool-note">This workspace has no routine entries to summarize.</p>
      )}
      {summaries?.map(({ title, counts, recent }) => (
        <section key={title} className="pane-tool-summary" aria-label={title}>
          <h3>{title}</h3>
          <dl>
            {counts.map(([name, count]) => (
              <div key={name} tabIndex={-1} data-pane-source={title + ' · ' + name + ' · ' + count}>
                <dt>{name}</dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
          {!!recent.length && (
            <>
              <h4>Recent records</h4>
              <ul>
                {recent.map((item) => (
                  <li key={item.id}>{item.title}</li>
                ))}
              </ul>
            </>
          )}
        </section>
      ))}
    </section>
  )
}

function LaunchButton({
  space,
  navigate,
  label,
}: {
  space: Destination
  navigate: ToolProps['navigate']
  label?: string
}) {
  return (
    <button className="btn" type="button" onClick={() => navigate(space)}>
      {label ?? 'Open ' + deskNames[space as keyof typeof deskNames]}
      <ArrowUpRight size={14} aria-hidden="true" />
    </button>
  )
}
