import { useState, useRef, useLayoutEffect, useDeferredValue } from 'react'
import {
  Activity,
  ArrowRight,
  BookOpenText,
  CheckSquare2,
  Folder,
  Inbox,
  MessageSquare,
  Search,
  SlidersHorizontal,
  Zap,
  MessagesSquare,
  Pin,
  Plus,
  type LucideIcon,
} from 'lucide-react'
import { toolIcons } from './ProjectTools'
import { Avatar } from './Avatar'
import { messageLinks, messageCaption, messageSearch } from './messageExchange'
import { deliveryLabel } from './messageDelivery'
import { isPermission } from './attention/signals.mjs'
import { label, status, statuses } from './model'
import { planningReplies, proposalSearch } from './proposalSearch'
import { matchWorkerGoal, WorkerGoalMatch } from './WorkerGoalMatch'
import type { Panel, Project, Worker } from './types'
import {
  bindings,
  commands,
  displayKey,
  shortcut,
  type Command,
  type Prefs,
  type SavedView,
} from './preferences'
import './quick-search.css'
import './message-exchange.css'

const filters = ['All', 'Agents', 'Tasks', 'Messages', 'Projects', 'Commands'] as const
type Result = {
  key: string
  title: string
  detail: string
  context?: string
  group: string
  source?: string
  action: () => void
  icon: LucideIcon
  worker?: Worker
  goal?: ReturnType<typeof matchWorkerGoal>
  shortcut?: string
  pin?: boolean
  request?: 'Open' | 'Resolved' | 'Expired'
  permission?: boolean
}
type Props = {
  openSavedView: (view: SavedView) => void
  projects: Project[]
  active: Project
  prefs: Prefs
  run: (command: Command) => void
  jump: (p: Project, panel?: Panel) => void
  close: () => void
}

function preview(text: string, term: string) {
  const start = Math.max(0, text.toLowerCase().indexOf(term) - 26)
  return (start ? '…' : '') + text.slice(start, start + 150).replace(/\s+/g, ' ')
}
function search(
  { projects, active, prefs, run, jump, openSavedView }: Props,
  query: string,
  section: string,
) {
  const q = query.trim().toLowerCase()
  const terms = q.split(/\s+/)
  const rows: (Result & { score: number })[] = []
  function collect(result: Result, project?: string) {
    if (section !== 'All' && section !== result.group) return
    const title = result.title.toLowerCase()
    const corpus = (title + ' ' + result.detail + ' ' + (result.source || '')).toLowerCase()
    const direct = terms.every((word) => corpus.includes(word))
    const goal = !direct && result.worker ? matchWorkerGoal(result.worker, terms, corpus) : undefined
    if (!direct && !goal) return
    const score =
      (q ? (title === q ? 20 : title.startsWith(q) ? 15 : title.includes(q) ? 10 : 0) : 0) +
      (result.pin ? 2 : 0)
    const key = JSON.stringify([project, result.group, result.key])
    rows.push({ ...result, key, score, goal })
  }
  const actions = commands
    .filter((k) => k !== 'palette')
    .map((id): Result => ({
      key: id,
      title: bindings[id][0],
      group: 'Commands',
      detail:
        toolIcons.has(id) || ['agent', 'task', 'message', 'tools'].includes(id) ? active.name : 'Workspace',
      source: id,
      icon:
        toolIcons.get(id) ??
        (id === 'settings'
          ? SlidersHorizontal
          : id === 'task' || id === 'agent'
            ? Plus
            : id === 'inbox'
              ? Inbox
              : id === 'message'
                ? MessagesSquare
                : Zap),
      action: () => run(id),
      shortcut: displayKey(shortcut(prefs, id)),
    }))
  for (const result of actions.slice(0, 5)) collect(result)
  for (const v of prefs.savedViews)
    collect({
      key: 'view:' + v.id,
      title: v.name,
      detail: 'Saved view · ' + v.page,
      group: 'Commands',
      icon: CheckSquare2,
      source: v.filter + ' ' + v.query,
      action: () => openSavedView(v),
    })
  for (const p of projects) {
    const add = (result: Result) => collect(result, p.id)
    const view = prefs.projectViews[p.id]
    const project = p.name + (p.demo ? ' · Demo' : '')
    add({
      key: p.id,
      group: 'Projects',
      title: p.name,
      detail: [view?.group, p.demo ? 'Example project' : p.cwd || p.branch].filter(Boolean).join(' · '),
      action: () => jump(p),
      icon: Folder,
      pin: view?.pin,
    })
    for (const w of p.workers) {
      if (w.archived && !q) continue
      add({
        key: w.id,
        group: 'Agents',
        title: w.name,
        detail: project + ' · ' + w.role + ' · ' + (w.archived ? 'Archived' : statuses[status(p, w)]),
        icon: Activity,
        worker: w,
        action: () => jump(p, { kind: 'thread', id: w.id }),
        source: w.branch,
        pin: view?.pins?.includes(w.id),
      })
    }
    if (!q && section === 'All') continue
    const proposal = proposalSearch(p, q)
    for (const i of p.issues) {
      if (!q && i.closed) continue
      const plan = proposal(i)
      add({
        key: i.id,
        group: 'Inbox',
        request: !i.closed ? 'Open' : i.closed === 'Expired' ? 'Expired' : 'Resolved',
        permission: !i.closed && isPermission(i),
        title: plan?.title ?? i.title,
        detail: [project, label(p, i.worker), plan?.state].filter(Boolean).join(' · '),
        context: plan?.context,
        source: [i.reason, i.closed, i.kind, plan?.source].join(' '),
        icon: Inbox,
        action: () => jump(p, plan?.panel ?? { kind: 'issue', id: i.id }),
      })
    }
    for (const t of p.tasks.slice().reverse()) {
      add({
        key: t.id,
        group: 'Tasks',
        title: t.title,
        detail: project + ' · ' + label(p, t.worker) + ' · ' + t.status,
        source: [t.context, t.evidence?.text, t.files, t.expected, t.result].join(' '),
        icon: CheckSquare2,
        action: () => jump(p, { kind: 'task', id: t.id }),
      })
    }
    for (const [key, text] of Object.entries(p.brief || {}))
      if (text)
        add({
          key: 'field:' + key,
          group: 'Brief',
          title: preview(text, terms[0]),
          detail: project + ' · ' + key,
          source: text,
          icon: BookOpenText,
          action: () => jump(p, { kind: 'brief' }),
        })
    for (const n of p.notes)
      add({
        key: 'note:' + n.id,
        group: 'Brief',
        title: preview(n.text, terms[0]),
        detail: project + ' · ' + (n.withdrawn ? 'Withdrawn decision' : n.decision ? 'Decision' : 'Finding'),
        source: n.text,
        icon: BookOpenText,
        action: () => jump(p, { kind: 'brief', id: n.id }),
      })
    if (section === 'All' || section === 'Messages') {
      const lookup = messageLinks(p)
      for (const m of p.messages) {
        const links = lookup(m)
        if (!links) continue
        const hit = q ? messageSearch(m, links, terms) : undefined
        add({
          key: 'message:' + m.id,
          group: 'Messages',
          title: hit?.label === '' && hit.preview ? hit.preview : preview(m.text, terms[0]),
          detail: [project, label(p, m.from) + ' → ' + label(p, m.to), messageCaption(m, links)].join(' · '),
          context: hit?.label ? hit.preview : undefined,
          source: [m.kind, deliveryLabel(m), ...(hit?.source ?? [])].join(' '),
          icon: MessageSquare,
          action: () => jump(p, { kind: 'message', id: m.id }),
        })
      }
    }
    if (q && (section === 'All' || section === 'Messages')) {
      const isDraft = planningReplies(p)
      for (const w of p.workers) {
        let matches = 0
        for (let i = w.chat.length - 1; i >= 0 && matches < 10; i--) {
          const c = w.chat[i]
          if (isDraft(w, c)) continue
          if (c.role === 'peer' || !terms.every((word) => c.text.toLowerCase().includes(word))) continue
          matches++
          add({
            key: JSON.stringify([w.id, c.id]),
            group: 'Messages',
            title: preview(c.text, terms[0]),
            detail: project + ' · ' + w.name + ' · Chat',
            source: c.text,
            icon: MessageSquare,
            action: () => jump(p, { kind: 'thread', id: w.id, source: c.id }),
          })
        }
      }
    }
  }
  for (const result of actions.slice(5)) collect(result)
  rows.sort((a, b) => b.score - a.score)
  // Prioritize open matches within the Inbox slots before limiting results.
  // Keep other results in place and preserve relevance within each state.
  const requests = rows.filter((r) => r.request)
  requests.sort(
    (a, b) =>
      Number(b.permission) - Number(a.permission) ||
      Number(b.request === 'Open') - Number(a.request === 'Open'),
  )
  let next = 0
  return rows.slice(0, 75).map((row) => (row.request ? requests[next++] : row))
}

export function QuickOpen(props: Props) {
  const [query, setQuery] = useState('')
  const [section, select] = useState<string>('All')
  const [selection, setSelection] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const value = useDeferredValue(query)
  const results = search(props, value, section)
  const index = results.findIndex((row) => row.key === selection)
  const selected = Math.max(0, index)
  useLayoutEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected, value, section])
  return (
    <div
      className="shade palette-shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.close()
      }}
      onKeyDown={(e) => {
        if (e.target !== input.current || e.nativeEvent.isComposing || e.defaultPrevented) return
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (!results.length) return
          const next = (selected + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length
          setSelection(results[next].key)
        } else if (e.key === 'Enter') {
          e.preventDefault()
          const row = value === query ? results[selected] : search(props, query, section)[0]
          row?.action()
        }
      }}
    >
      <section
        className="palette"
        role="dialog"
        aria-label="Quick search"
        aria-modal="true"
        tabIndex={-1}
        data-active-layer="search"
        style={{ display: 'flex', flexDirection: 'column', maxHeight: '84dvh' }}
      >
        <div className="quick-input">
          <Search size={19} />
          <input
            autoFocus
            ref={input}
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-label="Search workspace"
            aria-controls="quick-results"
            aria-activedescendant={results.length ? 'quick-' + selected : undefined}
            value={query}
            placeholder={
              section === 'Agents'
                ? 'Search by name, role, or goal…'
                : 'Search projects, agents, goals, tasks, or commands…'
            }
            onChange={(e) => {
              setQuery(e.target.value)
              setSelection(undefined)
            }}
          />
          <button onClick={props.close} aria-label="Close quick search">
            <kbd>Esc</kbd>
          </button>
        </div>
        <div className="quick-filters" style={{ flexShrink: 0 }}>
          {filters.map((name) => (
            <button
              key={name}
              aria-pressed={section === name}
              onClick={() => {
                select(name)
                setSelection(undefined)
                input.current?.focus()
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <div ref={list} role="listbox" tabIndex={-1} id="quick-results" aria-label="Search results">
          {results.map(
            (
              {
                key,
                title,
                detail,
                context,
                icon: Icon,
                worker,
                goal,
                action,
                group,
                shortcut,
                pin,
                request,
              },
              i,
            ) => (
              <button
                role="option"
                tabIndex={-1}
                id={'quick-' + i}
                key={key}
                aria-selected={i === selected}
                onClick={action}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={(e) => {
                  if (e.movementX || e.movementY) setSelection(key)
                }}
              >
                <div className="quick-symbol">
                  {worker ? <Avatar size={28} skin={worker.skin} /> : <Icon size={17} />}
                </div>
                <div className="quick-text">
                  <strong title={title}>{title}</strong>
                  <small title={detail}>{detail}</small>
                  {goal && <WorkerGoalMatch match={goal} />}
                  {context && (
                    <small className={group === 'Messages' ? 'message-match' : undefined} title={context}>
                      {context}
                    </small>
                  )}
                </div>
                {pin && <Pin size={13} />}
                {shortcut ? (
                  <kbd>{shortcut}</kbd>
                ) : (
                  <small className={request && 'quick-request'}>
                    {request && <span data-open={request === 'Open'}>{request}</span>}
                    <span>{group}</span>
                  </small>
                )}
              </button>
            ),
          )}
        </div>
        {!results.length && (
          <div className="blank" role="status">
            No matches. Try another name or phrase.
          </div>
        )}
        <div className="quick-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>↵</kbd> Open
          </span>
          <button onClick={() => props.run('settings')}>
            Settings <ArrowRight size={13} />
          </button>
        </div>
      </section>
    </div>
  )
}
