import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ChevronRight,
  History,
  Inbox,
  MessagesSquare,
  RefreshCw,
  Search,
  UserRoundPlus,
} from 'lucide-react'
import type { Action } from '../types'
import { usePanel } from './context'
import { AccountSelect, workerAccount } from './AccountSelect'
import { Head } from './Panel'
import { date } from './format'
import { ThreadPreview, type ThreadRecord } from './ThreadPreview'
import './thread-discovery.css'

type Choice = { id: string; name: string; preview: string; updatedAt?: number }
const name = (row: Choice) => row.name || row.preview || 'Untitled thread'
const accountFields = (accountId: string) => (accountId === 'default' ? {} : { accountId })

function Notice({ title, body, action }: { title: string; body?: string; action?: React.ReactNode }) {
  return (
    <div className="td-notice" role="status">
      <Inbox size={23} aria-hidden />
      <strong>{title}</strong>
      {body && <p>{body}</p>}
      {action}
    </div>
  )
}

// Reads are scoped to the mounted project, account and thread. Changing the selection,
// refreshing, or losing the connection retires any pending response.
function useRead<T>(type: 'listThreads' | 'previewThread', accountId: string, id?: string) {
  const { act } = usePanel()
  const reader = useRef<Action>(act)
  useLayoutEffect(() => {
    reader.current = act
  })
  const [result, set] = useState<T | null>()
  useEffect(() => {
    let live = true
    reader.current(type, { ...accountFields(accountId), ...(id && { threadId: id }) }).then(
      (value) => {
        if (!live) return
        const valid = id ? value?.id === id && Array.isArray(value.turns) : Array.isArray(value)
        set(valid ? value : null)
      },
      () => {
        if (live) set(null)
      },
    )
    return () => {
      live = false
    }
  }, [type, accountId, id])
  return result
}

function HistoryPane({ accountId, row, back }: { accountId: string; row: Choice; back: () => void }) {
  const { p, open, foreground } = usePanel()
  const [revision, refresh] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    // On phones the result list is replaced by this pane.
    if (
      heading.current &&
      !heading.current.closest('.td-grid')?.querySelector('.td-sidebar')?.getClientRects().length
    )
      heading.current.focus()
  }, [row.id])
  return (
    <div className="td-history">
      <div className="td-heading">
        <button type="button" className="rd-icon td-back" aria-label="Back to threads" onClick={back}>
          <ArrowLeft size={16} />
        </button>
        <div className="rd-fill">
          <h3 ref={heading} tabIndex={-1} dir="auto" title={name(row)}>
            {name(row)}
          </h3>
          <span className="td-id" dir="ltr">
            {row.id}
          </span>
        </div>
        <button
          type="button"
          className="rd-icon"
          title="Refresh preview"
          aria-label="Refresh preview"
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      <Preview
        key={revision}
        accountId={accountId}
        id={row.id}
        retry={() => refresh((n) => n + 1)}
        setup={() => {
          if (p.cwd && foreground !== false)
            open({ kind: 'worker', importThread: { id: row.id, cwd: p.cwd, ...accountFields(accountId) } })
        }}
      />
    </div>
  )
}
function Preview({
  accountId,
  id,
  setup,
  retry,
}: {
  accountId: string
  id: string
  setup: () => void
  retry: () => void
}) {
  const record = useRead<ThreadRecord>('previewThread', accountId, id)
  if (record === undefined) return <Notice title="Reading recent turns…" />
  if (!record)
    return (
      <Notice
        title="Preview unavailable"
        body="The thread may have moved or been imported. Refresh the list to check."
        action={
          <button className="rd-btn" onClick={retry}>
            Retry preview
          </button>
        }
      />
    )
  return (
    <>
      <div className="td-scroll">
        <ThreadPreview record={record} />
      </div>
      <div className="td-setup">
        <span>Check that the thread is free in Codex before importing.</span>
        <button type="button" className="rd-primary" onClick={setup}>
          <UserRoundPlus size={15} />
          Set up import
        </button>
      </div>
    </>
  )
}

function Directory({ accountId, retry }: { accountId: string; retry: () => void }) {
  const { p, snapshot } = usePanel()
  const items = useRead<Choice[]>('listThreads', accountId)
  const [query, search] = useState('')
  const [id, choose] = useState('')
  const limit = 40
  const [pageSize, more] = useState(limit)
  const selectedRow = useRef<HTMLButtonElement>(null)
  const field = useRef<HTMLInputElement>(null)
  const owned = new Set(
    [p, ...(snapshot?.projects ?? [])].flatMap((project) => project.workers.map((w) => w.codex)),
  )
  const available = items?.filter((item) => !owned.has(item.id)) ?? []
  const q = query.trim().toLowerCase()
  const matches = available.filter(
    (item) => !q || [item.id, item.name, item.preview].some((s) => s?.toLowerCase().includes(q)),
  )
  const selected = matches.find((item) => item.id === id)
  useLayoutEffect(() => {
    if (id && !selected) choose('')
  }, [id, selected])
  function back() {
    const button = selectedRow.current
    choose('')
    requestAnimationFrame(() => (button?.isConnected ? button : field.current)?.focus())
  }
  if (items === undefined) return <Notice title="Looking for threads in this checkout…" />
  if (!items)
    return (
      <Notice
        title="Could not load threads"
        body="Check the local Codex connection and try again."
        action={
          <button type="button" className="rd-btn" onClick={retry}>
            Try again
          </button>
        }
      />
    )
  if (!available.length)
    return (
      <Notice
        title="No other threads in this checkout"
        body="Only conversations from this exact folder appear here. Threads already in Relay are excluded."
      />
    )
  return (
    <div className="td-grid" data-selected={!!selected}>
      <div className="td-sidebar">
        <label className="td-search">
          <Search size={15} aria-hidden />
          <input
            ref={field}
            type="search"
            aria-label="Search threads"
            placeholder="Search threads"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              more(limit)
              choose('')
            }}
          />
        </label>
        <div className="td-count" role="status">
          {matches.length} {matches.length === 1 ? 'thread' : 'threads'} · Recently updated
        </div>
        <div className="td-results" role="group" aria-label="Codex threads">
          {!matches.length && (
            <Notice title="No matching threads" body="Try a different name, ID or snippet." />
          )}
          {matches.slice(0, pageSize).map((row) => (
            <button
              type="button"
              key={row.id}
              ref={selected === row ? selectedRow : undefined}
              className="td-row"
              aria-pressed={selected === row}
              onClick={() => choose(row.id)}
            >
              <div className="td-label">
                <strong dir="auto">{name(row)}</strong>
                <ChevronRight size={14} />
              </div>
              {row.name && row.preview && row.preview !== row.name && (
                <span className="td-snippet" dir="auto">
                  {row.preview}
                </span>
              )}
              <span className="td-meta">
                <code>{row.id.slice(-8)}</code>
                {row.updatedAt && <time>{date(row.updatedAt)}</time>}
              </span>
            </button>
          ))}
          {matches.length > pageSize && (
            <button type="button" className="rd-btn" onClick={() => more((n) => n + limit)}>
              Show more threads
            </button>
          )}
        </div>
      </div>
      {selected ? (
        <HistoryPane key={selected.id} accountId={accountId} row={selected} back={back} />
      ) : (
        <div className="td-placeholder">
          <History size={27} aria-hidden />
          <strong>Preview a conversation</strong>
          <p>Select a thread to read up to three recent turns before importing it.</p>
        </div>
      )}
    </div>
  )
}

export function ThreadDiscovery() {
  const scope = usePanel()
  const { p, open, snapshot } = scope
  const [accountId, choose] = useState('default')
  const [revision, refresh] = useState(0)
  const reload = () => refresh((n) => n + 1)
  const local = !p.demo && !!p.cwd
  const picker = workerAccount(scope, accountId)
  const account = picker ? picker.selected : snapshot?.accounts?.find((a) => a.id === 'default')
  const connected =
    !p.activityStale &&
    (picker || snapshot?.accounts
      ? !!account?.online && account.signedIn
      : snapshot?.online !== false && snapshot?.signedIn !== false)
  return (
    <>
      <Head
        icon={<MessagesSquare size={19} />}
        title="Find Codex threads"
        detail={!picker && account ? p.name + ' · ' + account.name + ' account' : p.name}
        actions={
          local &&
          connected && (
            <button
              type="button"
              className="rd-icon"
              title="Refresh threads"
              aria-label="Refresh threads"
              onClick={reload}
            >
              <RefreshCw size={16} />
            </button>
          )
        }
      />
      {local && (connected || picker) && (
        <div className="td-location">
          {picker && (
            <div className="td-account" title={account?.name}>
              <AccountSelect account={picker} mode="discover" choose={choose} />
            </div>
          )}
          <code title={p.cwd} dir="ltr">
            {p.cwd}
          </code>
          <span>Read-only history · Live activity in other sessions is unknown.</span>
        </div>
      )}
      {!local ? (
        <Notice
          title="Choose a local repository"
          body="The demo has no Codex conversations. Open a project to find its existing threads."
          action={
            <button type="button" className="rd-primary" onClick={() => open({ kind: 'repo' })}>
              Open repository
            </button>
          }
        />
      ) : !connected ? (
        <Notice
          title={
            picker?.problem
              ? 'Codex account ' + picker.problem.toLowerCase()
              : 'Connect to Codex to find threads'
          }
          body={
            picker?.problem
              ? 'Choose another account or check the connection settings.'
              : 'Recent conversations will be available when the connection is restored.'
          }
          action={
            <button
              className="rd-btn"
              type="button"
              onClick={() => open({ kind: 'settings', tab: 'account' })}
            >
              Connection settings
            </button>
          }
        />
      ) : (
        <Directory key={accountId + ':' + revision} accountId={accountId} retry={reload} />
      )}
    </>
  )
}
