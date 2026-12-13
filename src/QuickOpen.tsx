import { inboxQuestions } from './inboxQuestions'
import { messageLabels } from './peerLabels'
import { projectTags } from './projectLabels'
import { agentLabel, agentLabels } from './agentLabel'
import { useState, useRef, useLayoutEffect, useDeferredValue, useMemo } from 'react'
import {
  Activity,
  ArrowRight,
  BookOpenText,
  CalendarClock,
  CheckSquare2,
  Folder,
  History,
  Inbox,
  MessageSquare,
  Search,
  SlidersHorizontal,
  Workflow,
  Zap,
  MessagesSquare,
  Pin,
  Plus,
  type LucideIcon,
} from 'lucide-react'
import { toolIcons } from './ProjectTools'
import { Avatar } from './Avatar'
import { threadAccounts } from './work/threadAccount'
import { quickMissions } from './quickMissions'
import type { RecentThread } from './recentThreads'
import { uniqueById } from './records'
import { messageLinks, messageCaption, messageSearch } from './messageExchange'
import { deliveryLabel } from './messageDelivery'
import { isPermission, threadKey } from './attention/signals.mjs'
import { label, status, statuses } from './model'
import { decisionRecord } from './work/decisionRecord'
import { planningReplies, proposalSearch } from './proposalSearch'
import { matchWorkerGoal, WorkerGoalMatch } from './WorkerGoalMatch'
import type { Account, Message, Panel, Project, Worker } from './types'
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

const resultLimit = 75
const recentGroup = 'Recent threads'
const switchStates = ['blocked', 'working', 'waiting']
const filters = [
  'All',
  'Agents',
  recentGroup,
  'Tasks',
  'Missions',
  'Messages',
  'Projects',
  'Commands',
] as const
type Result = {
  key: string
  title: string
  detail: string
  exchange?: string
  context?: string
  group: string
  groupLabel?: string
  threadStatus?: string
  account?: string
  source?: string
  action: () => void
  icon: LucideIcon
  worker?: Worker
  goal?: ReturnType<typeof matchWorkerGoal>
  shortcut?: string
  pin?: boolean
  taggedTitle?: boolean
  request?: ReturnType<typeof decisionRecord>['state']
  permission?: boolean
  state?: string
  goalTitle?: string
  timestamp?: string
  priority?: number
  fixedTarget?: boolean
}
type Props = {
  accounts?: Account[]
  recent?: RecentThread[]
  previous?: RecentThread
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
  { projects, accounts, active, prefs, run, jump, openSavedView, recent = [], previous }: Props,
  query: string,
  section: string,
  tags: ReadonlyMap<string, string>,
) {
  const q = query.trim().toLowerCase()
  const terms = q.split(/\s+/)
  const words = new Set(terms)
  const rows: (Result & { score: number })[] = []
  const missions: typeof rows = []
  const relevance = (title: string) =>
    !q ? 0 : title === q ? 20 : title.startsWith(q) ? 15 : title.includes(q) ? 10 : 0
  function collect(result: Result, project?: string) {
    if (section !== 'All' && section !== result.group) return
    const title = result.title.toLowerCase()
    const detail = result.group === 'Missions' ? '' : result.detail
    // A copied full project ID still works even when only its tag is visible.
    const id = project && words.has(project.toLowerCase()) ? project : undefined
    const corpus = [title, detail, result.exchange, result.source, id].join(' ').toLowerCase()
    const direct = terms.every((word) => corpus.includes(word))
    const goal = !direct && result.worker ? matchWorkerGoal(result.worker, terms, corpus) : undefined
    if (!direct && !goal) return
    const score =
      Math.max(relevance(title), result.goalTitle ? relevance(result.goalTitle.toLowerCase()) : 0) +
      (result.pin ? 2 : 0)
    const key = JSON.stringify([project, result.group, result.key])
    if (result.group === 'Missions') missions.push({ ...result, key, score })
    else {
      const row = { ...result, key, score, goal }
      rows.push(row)
      return row
    }
  }

  const byProject = new Map(projects.map((p) => [p, threadAccounts(p, accounts)]))
  function thread(p: Project, w: Worker) {
    const account = byProject.get(p)?.(w)
    return {
      // A held selection must not transfer to a replacement account.
      key: JSON.stringify([w.id, !!p.demo, w.accountId, w.provider, account]),
      account,
      source: [w.provider !== 'claude' && w.branch, account].filter(Boolean).join(' '),
      worker: w,
      fixedTarget: true,
      action: () => jump(p, { kind: 'thread', id: w.id }),
    }
  }

  const projectTitle = (p: Project) => {
    const tag = !p.demo && tags.get(p.id)
    return tag ? p.name + ' · ' + tag : p.name
  }
  const projectName = (p: Project) => projectTitle(p) + (p.demo ? ' · Demo' : '')
  if (section === recentGroup) {
    // Keep visit order even while filtering. Resolve names from this snapshot.
    for (const { project: p, worker: w, current } of recent) {
      collect(
        {
          ...thread(p, w),
          group: recentGroup,
          groupLabel: current ? 'Current' : 'Recent',
          title:
            agentLabel(
              p.workers.filter((other) => !other.archived),
              w,
            ) ?? w.name,
          detail: [projectName(p), w.role, statuses[status(p, w)]].join(' · '),
          icon: History,
        },
        p.id,
      )
    }
    return rows
  }

  const byScore = (a: { score: number }, b: { score: number }) => b.score - a.score
  if (section === 'Missions' || (section === 'All' && q)) {
    const unique = uniqueById(projects)
    const now = Date.now()
    for (const p of unique) {
      for (const { panel, ...row } of quickMissions(p, terms, now, projectTitle(p))) {
        collect(
          {
            ...row,
            group: 'Missions',
            fixedTarget: true,
            icon: panel.tab ? CalendarClock : Workflow,
            action: () => jump(p, panel),
          },
          p.id,
        )
      }
    }
    missions.sort((a, b) => byScore(a, b) || a.priority! - b.priority!)
    if (section === 'Missions') return missions.slice(0, resultLimit + 1)
  }

  const actions = commands
    .filter((k) => k !== 'palette' && k !== 'lastThread')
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
  const emptyAll = section === 'All' && !q
  const roster = new Set(uniqueById(projects))
  const visits = new Map(
    recent.map(({ project, worker, current }, index) => [
      threadKey(project, worker.id),
      current ? -1 : index,
    ]),
  )
  type Suggestion = { row: (typeof rows)[number]; status: string; detail: string; recent: boolean }
  const visited: Suggestion[] = []
  const live = switchStates.map(() => [] as Suggestion[])
  for (const p of projects) {
    const add = (result: Result) => collect(result, p.id)
    const view = prefs.projectViews[p.id]
    const project = projectName(p)
    add({
      key: p.id,
      group: 'Projects',
      title: projectTitle(p),
      taggedTitle: !p.demo && tags.has(p.id),
      detail: [view?.group, p.demo ? 'Example project' : p.cwd || p.branch].filter(Boolean).join(' · '),
      action: () => jump(p),
      icon: Folder,
      pin: view?.pin,
    })
    // An account label cannot disambiguate two identical navigation IDs.
    const workers = roster.has(p) ? uniqueById(p.workers) : []
    const names = agentLabels(q ? workers : workers.filter((w) => !w.archived))
    for (const w of workers) {
      if (w.archived && !q) continue
      const state = status(p, w)
      const activity = w.archived
        ? 'Archived'
        : emptyAll && p.activityStale
          ? 'Reconnecting'
          : statuses[state]
      const detail = project + ' · ' + w.role
      const row = add({
        ...thread(p, w),
        group: 'Agents',
        title: names.get(w.id) ?? w.name,
        detail: detail + ' · ' + activity,
        icon: Activity,
        pin: view?.pins?.includes(w.id),
      })
      if (!emptyAll || !row || row.pin || !!p.demo !== !!active.demo) continue
      const visit = visits.get(threadKey(p, w.id))
      if (visit === -1) continue
      const suggestion = { row, status: activity, detail, recent: visit !== undefined }
      if (visit !== undefined) visited[visit] = suggestion
      if (!p.activityStale) live[switchStates.indexOf(state)]?.push(suggestion)
    }
    if (emptyAll) continue
    const conversations = section === 'All' || section === 'Messages'
    const participants = conversations && roster.has(p) && messageLabels(p)
    const escalations = participants ? inboxQuestions(p) : new Set<Message>()
    const routes = new Map<string, string>()
    if (participants)
      for (const m of escalations) routes.set(m.id, participants.sender(m) + ' → ' + participants.name(m.to))
    const proposal = proposalSearch(p, q)
    for (const i of section === 'All' && participants ? uniqueById(p.issues) : []) {
      if (!q && i.closed) continue
      const plan = proposal(i)
      const peer = i.kind === 'question' && 'peerQuestion' in i && i.peerQuestion === true
      const exchange = peer && !i.closed && i.message ? routes.get(i.message) : undefined
      const owner = peer && participants ? participants.name(i.worker) : label(p, i.worker)
      const record = decisionRecord(p, i, q)
      add({
        key: i.id,
        group: 'Inbox',
        fixedTarget: peer,
        request: record.state,
        permission: !i.closed && isPermission(i),
        title: plan?.title ?? i.title,
        exchange,
        detail: exchange ? project : [project, owner, plan?.state].filter(Boolean).join(' · '),
        context:
          plan?.context || record.match || (record.context !== record.state ? record.context : undefined),
        source: [record.source, plan?.source].join(' '),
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
    if (participants) {
      const lookup = messageLinks(p, escalations)
      for (const m of p.messages) {
        const links = lookup(m)
        if (!links) continue
        const hit = q ? messageSearch(m, links, terms) : undefined
        const exchange = links.inbox ? routes.get(m.id) : undefined
        add({
          key: 'message:' + m.id,
          fixedTarget: !!exchange,
          group: 'Messages',
          title: hit?.label === '' && hit.preview ? hit.preview : preview(m.text, terms[0]),
          exchange,
          detail: exchange
            ? deliveryLabel(m, links.hold) + ' · ' + project
            : [
                deliveryLabel(m, links.hold),
                project,
                participants.sender(m) + ' → ' + participants.name(m.to),
                messageCaption(m, links),
              ].join(' · '),
          context: hit?.label ? hit.preview : undefined,
          source: [m.kind, exchange && messageCaption(m, links), ...(hit?.source ?? [])].join(' '),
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
            fixedTarget: true,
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
  // The previous-thread command remains searchable without duplicating a suggestion.
  if (previous && (section === 'Commands' || q)) {
    const { project, worker } = previous
    collect({
      key: JSON.stringify(['lastThread', project.id, worker.id, !!project.demo]),
      title: bindings.lastThread[0],
      group: 'Commands',
      detail: 'Previous conversation',
      context: worker.name + ' · ' + projectName(project),
      source: 'lastThread',
      icon: History,
      fixedTarget: true,
      shortcut: displayKey(shortcut(prefs, 'lastThread')),
      action: () => run('lastThread'),
    })
  }
  rows.sort(byScore)
  if (emptyAll) {
    // Keep pins and the first two commands in place. Prefer the two most
    // recent other threads, then live work, then an older visit if needed.
    const other = visited.filter(Boolean)
    const order = new Set([...other.slice(0, 2), ...live.flat(), ...other.slice(2)])
    const picks = [...order].slice(0, 3)
    for (const { row, recent, status, detail } of picks) {
      rows.splice(rows.indexOf(row), 1)
      row.groupLabel = recent ? 'Recent' : 'Thread'
      row.threadStatus = status
      row.detail = detail
    }
    const firstCommand = rows.findIndex((row) => row.group === 'Commands')
    rows.splice(firstCommand + 2, 0, ...picks.map((s) => s.row))
    return rows.slice(0, resultLimit)
  }
  // Prioritize open matches within the Inbox slots before limiting results.
  // Keep other results in place and preserve relevance within each state.
  const requests = rows.filter((r) => r.request)
  requests.sort(
    (a, b) =>
      Number(b.permission) - Number(a.permission) ||
      Number(b.request === 'Open') - Number(a.request === 'Open'),
  )
  let next = 0
  const page = rows.slice(0, resultLimit).map((row) => (row.request ? requests[next++] : row))
  // Add only a few run suggestions in All. Keep existing ties (especially
  // proposal history and commands) and every previously visible open request.
  for (const run of missions.slice(0, 5)) {
    const at = page.findIndex((row) => row.request !== 'Open' && row.score < run.score)
    page.splice(at < 0 ? page.length : at, 0, run)
  }
  let end = page.length - 1
  while (page.length > resultLimit) {
    if (page[end].request !== 'Open') page.splice(end, 1)
    end--
  }
  return page
}

function placeholder(section: string, accounts?: Account[]) {
  const mixed = accounts?.some((a) => a?.id !== 'default')
  if (section === recentGroup) return mixed ? 'Recent thread or account…' : 'Search recent threads…'
  if (section === 'Agents') return mixed ? 'Name, role, goal, or account…' : 'Search by name, role, or goal…'
  if (section === 'Missions') return 'Goal, stage, or owner…'
  return 'Search projects, agents, goals, tasks, or commands…'
}

export function QuickOpen(props: Props) {
  const [query, setQuery] = useState('')
  const [section, select] = useState<string>('All')
  const [selection, setSelection] = useState<Pick<Result, 'key' | 'fixedTarget'>>()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const value = useDeferredValue(query)
  const tags = useMemo(() => projectTags(props.projects), [props.projects])
  const matches = useMemo(() => search(props, value, section, tags), [props, value, section, tags])
  const results = matches.slice(0, resultLimit)
  const index = results.findIndex((row) => row.key === selection?.key)
  const stale =
    value === query && !!selection && index < 0 && (selection.fixedTarget || results[0]?.fixedTarget)
  const selected = stale ? -1 : Math.max(0, index)
  // Pin even the initial selection for exact targets. A refresh can retire
  // a thread, reorder runs, or replace a due revision.
  const first = !selection && value === query && results[0]?.fixedTarget ? results[0].key : undefined
  useLayoutEffect(() => {
    if (first) setSelection({ key: first, fixedTarget: true })
  }, [first])
  useLayoutEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected, value, section, results[selected]?.exchange])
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
          const down = e.key === 'ArrowDown'
          const from = stale && !down ? 0 : selected
          const next = (from + (down ? 1 : -1) + results.length) % results.length
          const { key, fixedTarget } = results[next]
          setSelection({ key, fixedTarget })
        } else if (e.key === 'Enter') {
          e.preventDefault()
          if (e.repeat) return
          if (value === query) results[selected]?.action()
          else {
            // Typing resets selection. A later arrow or pointer choice must
            // still match the new filter, even before deferred results commit.
            const current = search(props, query, section, tags).slice(0, resultLimit)
            const row = selection ? current.find((r) => r.key === selection.key) : current[0]
            row?.action()
          }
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
            aria-activedescendant={results.length && !stale ? 'quick-' + selected : undefined}
            value={query}
            placeholder={placeholder(section, props.accounts)}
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
        {results.length > 0 && (stale || matches.length > resultLimit) && (
          <div className="quick-mission-note" role="status">
            {stale
              ? 'This selection changed. Choose a result again.'
              : 'Showing the first ' + resultLimit + ' matches. Narrow your search to find more.'}
          </div>
        )}
        <div ref={list} role="listbox" tabIndex={-1} id="quick-results" aria-label="Search results">
          {results.map(
            (
              {
                key,
                title,
                taggedTitle,
                detail,
                exchange,
                context,
                icon: Icon,
                worker,
                goal,
                action,
                group,
                groupLabel,
                threadStatus,
                account,
                shortcut,
                pin,
                request,
                state,
                timestamp,
                priority,
                fixedTarget,
              },
              i,
            ) => (
              <button
                role="option"
                data-mission={state ? true : undefined}
                data-recent={
                  threadStatus || group === recentGroup || (group === 'Commands' && fixedTarget)
                    ? true
                    : undefined
                }
                tabIndex={-1}
                id={'quick-' + i}
                key={key}
                aria-selected={i === selected}
                onClick={action}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={(e) => {
                  if ((e.movementX || e.movementY) && key !== selection?.key)
                    setSelection({ key, fixedTarget })
                }}
              >
                <div className="quick-symbol">
                  {worker ? <Avatar size={28} skin={worker.skin} /> : <Icon size={17} />}
                </div>
                <div className="quick-text">
                  <strong
                    title={title}
                    style={taggedTitle ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined}
                  >
                    {title}
                  </strong>
                  <small
                    className={
                      group === 'Messages' && (!fixedTarget || exchange) ? 'message-meta' : undefined
                    }
                    title={timestamp ? detail + ' · ' + timestamp : detail}
                  >
                    {exchange && group === 'Messages' && (
                      <>
                        <b className="quick-inbox">Answer in Inbox</b> ·{' '}
                      </>
                    )}
                    {detail}
                    {timestamp && <span className="quick-mission-time"> · {timestamp}</span>}
                  </small>
                  {exchange && (
                    <small className="message-meta quick-route" title={exchange}>
                      {exchange}
                    </small>
                  )}
                  {account && (
                    <small style={{ display: 'block', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                      <bdi>{account}</bdi>
                    </small>
                  )}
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
                  <small className={(request || state || threadStatus) && 'quick-request'}>
                    {threadStatus && (
                      <span data-open={threadStatus === statuses.blocked}>{threadStatus}</span>
                    )}
                    {request && <span data-open={request === 'Open'}>{request}</span>}
                    {state && <span data-open={priority === 0}>{state}</span>}
                    <span>{groupLabel || group}</span>
                  </small>
                )}
              </button>
            ),
          )}
        </div>
        {!results.length && (
          <div className="blank" role="status">
            {section === recentGroup
              ? value.trim()
                ? 'No matching recent threads.'
                : 'Open a conversation to see it here in this tab.'
              : section === 'Missions'
                ? value.trim()
                  ? 'No matching missions. Try a goal, stage, or owner.'
                  : 'No mission runs or scheduled reviews due.'
                : 'No matches. Try another name or phrase.'}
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
