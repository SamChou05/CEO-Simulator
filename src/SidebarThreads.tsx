import { useThreadNames } from './threadOutline'
import { useState } from 'react'
import { BellRing, CheckCheck, Mail, PenLine, Pin, Search, SlidersHorizontal } from 'lucide-react'
import { useAttention } from './attention/useAttention'
import { draftKey, readLocalText, useDraftPresence } from './localDrafts'
import { elapsed } from './model'
import { unreadAt, useReplyUpdates } from './office/unread'
import type { Prefs, WorkspacePrefs } from './preferences'
import { sidebarRows } from './sidebarRows'
import type { Account, Panel, Project } from './types'
import './sidebar-threads.css'

type Props = {
  projects: Project[]
  current: Project
  accounts: Account[]
  active?: string
  ui: WorkspacePrefs
  jump(project: Project, panel: Panel): void
}
type Row = ReturnType<typeof sidebarRows>[number]
const filters = ['All', 'Unread', 'Needs you', 'Working', 'Done', 'Drafts', 'Pinned', 'Hidden'] as const
type Filter = (typeof filters)[number]
const pageSize = 40

function matches(row: Row, filter: Filter, draft: boolean) {
  if (filter === 'Drafts') return draft
  if (row.quiet) return filter === 'Hidden'
  switch (filter) {
    case 'Unread':
      return row.unread !== undefined
    case 'Needs you':
      return !!row.reason
    case 'Working':
      return row.running
    case 'Done':
      return row.done
    case 'Pinned':
      return row.pinned
    case 'All':
      return true
    default:
      return false
  }
}

function ThreadName({
  row,
  active,
  draft,
  open,
}: {
  row: Row
  active: boolean
  draft: boolean
  open(): void
}) {
  const { name, repo, unread, state, at, detail, pinned } = row
  const title = [row.topic, name, repo, state, detail, at && new Date(at).toLocaleString()]
    .filter(Boolean)
    .join(' · ')
  return (
    <button className="st-open" onClick={open} aria-current={active || undefined} title={title}>
      <span className="st-heading">
        {unread !== undefined && <Mail size={13} aria-label="Unread reply" />}
        <bdi>{row.topic || name}</bdi>
        {pinned && <Pin size={12} aria-label="Pinned" />}
        {draft && <PenLine size={12} aria-label="Unsent draft" />}
        {!!at && <small>{elapsed(at)}</small>}
      </span>
      <bdi>
        {row.topic ? name + ' · ' : ''}
        <bdi className="st-repo">{repo}</bdi>
      </bdi>
      {row.under && <bdi title={'Subthread of ' + row.under}>↳ {row.under}</bdi>}
      {detail && detail !== row.topic && <bdi>{detail}</bdi>}
      <span className="st-state" data-alert={!!row.reason} data-running={row.running}>
        {state}
      </span>
    </button>
  )
}

function Customize({ ui: { prefs, update } }: { ui: WorkspacePrefs }) {
  return (
    <div className="st-settings">
      <label>
        Sort
        <select
          aria-label="Sort threads"
          value={prefs.threadOrder}
          onChange={(e) => update({ threadOrder: e.target.value as Prefs['threadOrder'] })}
        >
          <option value="recent">Newest first</option>
          <option value="oldest">Oldest first</option>
          <option value="attention">Needs you first</option>
        </select>
      </label>
      <label>
        Show
        <select
          aria-label="Show thread detail"
          value={prefs.threadDetail}
          onChange={(e) => update({ threadDetail: e.target.value as Prefs['threadDetail'] })}
        >
          <option value="status">Status only</option>
          <option value="task">Task</option>
          <option value="checkout">Checkout</option>
          <option value="account">Account</option>
        </select>
      </label>
    </div>
  )
}

export function SidebarThreads({ projects, current, accounts, ui, active, jump }: Props) {
  const focus = useAttention(projects)
  useReplyUpdates()
  const [filter, choose] = useState<Filter>('All')
  const [query, search] = useState('')
  const [settings, customize] = useState(false)
  const [limit, more] = useState(pageSize)
  const [batch, review] = useState<string[]>()
  const term = query.trim().toLowerCase()
  const { saved } = useThreadNames()
  const all = sidebarRows(projects, current, accounts, ui.prefs, focus, saved)
  const rows = all.filter((row) => row.search.includes(term))
  const presence = useDraftPresence(rows.map((row) => draftKey(row.project.id, row.worker.id)))
  const drafts = new Set(rows.filter((_, i) => presence[i] === '1'))
  const matching = (view: Filter) => rows.filter((row) => matches(row, view, drafts.has(row)))
  const filtered = matching(filter)
  const shown = filtered.slice(0, limit)
  const selected = new Set(batch)
  const eligible = (row: Row) => row.selection && row.key !== active && !drafts.has(row)
  const choices = filter === 'Done' ? shown.filter(eligible) : []
  const picked = choices.filter((row) => selected.has(row.selection!))
  function reset() {
    more(pageSize)
    review(undefined)
  }
  function settle() {
    // Never include a newcomer after a reorder, or hide a newer reply/draft
    // that arrived in another tab between painting and clicking.
    const safe = picked.filter(
      (row) =>
        !readLocalText(draftKey(row.project.id, row.worker.id)) &&
        unreadAt(row.project, row.worker) === undefined,
    )
    if (safe.length) focus.settleBatch(safe)
    review(undefined)
  }
  if (!all.length && !query && filter === 'All' && !settings)
    return (
      <section className="projects st-list" aria-label="Workspace threads">
        <p className="st-empty">No threads yet.</p>
      </section>
    )
  return (
    <section className="projects st-list" aria-label="Workspace threads">
      <div className="st-tools">
        <div className="st-find">
          <Search size={14} aria-hidden />
          <input
            type="search"
            aria-label="Search threads"
            placeholder="Search threads"
            value={query}
            onChange={(e) => {
              search(e.target.value)
              reset()
            }}
          />
        </div>
        <div className="st-options">
          <select
            aria-label="Filter threads"
            value={filter}
            onChange={(e) => {
              choose(e.target.value as Filter)
              reset()
            }}
          >
            {filters.map((f) => (
              <option key={f} value={f}>
                {f} · {matching(f).length}
              </option>
            ))}
          </select>
          <button
            className="icon-btn"
            title="Customize threads"
            aria-label="Customize threads"
            aria-expanded={settings}
            onClick={() => customize(!settings)}
          >
            <SlidersHorizontal size={15} />
          </button>
        </div>
        {settings && <Customize ui={ui} />}
        {focus.temporary && <small role="status">Hidden threads last only in this tab.</small>}
      </div>
      {filter === 'Done' &&
        (batch ? (
          <div className="st-batch">
            <p>Hide marked threads until new activity. Work continues.</p>
            <button onClick={() => review(undefined)}>Cancel</button>
            <button disabled={!picked.length} onClick={settle}>
              Settle {picked.length}
            </button>
          </div>
        ) : (
          !!choices.length && (
            <button className="st-mark" onClick={() => review(choices.map((row) => row.selection!))}>
              <CheckCheck size={14} /> Select finished · {choices.length}
            </button>
          )
        ))}
      {!shown.length && (
        <p className="st-empty">
          {term
            ? 'No matching threads.'
            : filter === 'All'
              ? 'No visible threads.'
              : 'No threads in this view.'}
        </p>
      )}
      {shown.map((row) => {
        const { project, worker, key, repo, name, reason, quiet, selection } = row
        const label = name + ' in ' + repo
        const target = row.review
        return (
          <div className="st-row" key={key}>
            <ThreadName
              row={row}
              active={key === active}
              draft={drafts.has(row)}
              open={() => jump(project, { kind: 'thread', id: worker.id })}
            />
            {batch ? (
              selection &&
              eligible(row) && (
                <input
                  type="checkbox"
                  aria-label={'Select ' + label}
                  checked={selected.has(selection)}
                  onChange={(e) =>
                    review(e.target.checked ? [...batch, selection] : batch.filter((id) => id !== selection))
                  }
                />
              )
            ) : quiet ? (
              <button
                className="icon-btn"
                aria-label={'Wake ' + label}
                title="Wake thread"
                onClick={() => focus.wake(project, worker)}
              >
                <BellRing size={15} />
              </button>
            ) : reason ? (
              target && (
                <button
                  className="icon-btn st-alert"
                  aria-label={'Review ' + label}
                  title={reason}
                  onClick={() => jump(project, target)}
                >
                  <BellRing size={15} />
                </button>
              )
            ) : (
              !project.activityStale && (
                <button
                  className="icon-btn"
                  aria-label={'Settle ' + label}
                  title="Settle until the next update"
                  onClick={() => focus.settle(project, worker)}
                >
                  <CheckCheck size={16} />
                </button>
              )
            )}
          </div>
        )
      })}
      {filtered.length > limit && (
        <button className="st-mark" onClick={() => more(limit + pageSize)}>
          Show more · {filtered.length - limit} left
        </button>
      )}
    </section>
  )
}
