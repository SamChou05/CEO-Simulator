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
  Columns2,
  ArrowLeft,
  Cable,
  FileText,
  Folder,
  History,
  Inbox,
  PanelsTopLeft,
  MessageSquare,
  Search,
  SlidersHorizontal,
  Workflow,
  UserRound,
  UsersRound,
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
import { quickConnect, quickPairs, quickRules, type Sender } from './quickConnect'
import { quickPresets, previewScope, useQuickPresets } from './teams/quickPresets'
import type { Preset } from './teams/presets.mjs'
import { splitChats } from './splitChatTarget'
import { useSplitPins, type SplitPair } from './useSplitPins'
import { layerName } from './office/mapVisit'
import { starterNames, useLayoutLibrary, type Layout, type Starter } from './workspaceLayoutsStore'
import { guardEnterRepeat } from './workspaceLayoutKeys'
import type { RecentThread } from './recentThreads'
import { unique, uniqueById } from './records'
import { useQuickPins, type QuickPin } from './files/quickPins'
import { citationFor } from './files/excerpts'
import { messageLinks, messageCaption, messageSearch } from './messageExchange'
import { deliveryLabel } from './messageDelivery'
import { isPermission, threadKey } from './attention/signals.mjs'
import { label, status, statuses } from './model'
import { decisionRecord } from './work/decisionRecord'
import { planningReplies, proposalSearch } from './proposalSearch'
import { matchWorkerGoal, WorkerGoalMatch } from './WorkerGoalMatch'
import type { Account, Message, Panel, Project, Snapshot, Worker } from './types'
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
  filePin?: QuickPin
  revision?: Preset | Layout
  rule?: boolean
  fixedTarget?: boolean
}
type Props = {
  connect?: Snapshot
  accounts?: Account[]
  recent?: RecentThread[]
  previous?: RecentThread
  openSavedView: (view: SavedView) => void
  restoreLayout?: (layout: Layout) => void
  previewStarter?: (name: Starter) => void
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
  {
    projects,
    accounts,
    active,
    prefs,
    run,
    jump,
    openSavedView,
    restoreLayout,
    previewStarter,
    recent = [],
    previous,
  }: Props,
  query: string,
  section: string,
  tags: ReadonlyMap<string, string>,
  layouts: Layout[] = [],
  pairs: SplitPair[] = [],
  files: QuickPin[] = [],
  presets: Preset[] = [],
) {
  const q = query.trim().toLowerCase()
  const layout = query.trim().match(/^(?:\/ui\b|ui:|customize relay\b)\s*(.*)$/i)
  if (layout && (section === 'All' || section === 'Commands')) {
    const text = layout[1]
    const result: Result & { score: number } = {
      key: 'layout-prompt',
      title: 'Customize Relay',
      detail: text || 'Describe your workspace',
      group: 'Commands',
      icon: SlidersHorizontal,
      score: 20,
      action: () => jump(active, { kind: 'settings', tab: 'workspace', layoutPrompt: { text } }),
    }
    return [result]
  }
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
  // Keep ordinary searches unchanged. Explicit rule lookups rank ahead
  // of even exact pinned titles (20 + 2), without waiting for file pins.
  const prefix = terms[0] === 'completion' ? 1 : 0
  const pairQuery = terms[0] === 'connect' && terms.length > 1
  if (
    (pairQuery || (active.completionRules?.length && ['rule', 'rules'].includes(terms[prefix]))) &&
    (section === 'All' || section === 'Commands') &&
    unique(projects, active.id) === active
  ) {
    const snapshot = { projects, accounts, online: !!accounts?.some((a) => a.online) }
    const rules = pairQuery
      ? quickPairs(active, snapshot, terms.slice(1).join(' '), resultLimit + 1)
      : quickRules(active, snapshot, terms.slice(prefix + 1), resultLimit + 1)
    for (const { key, title, state, panel } of rules) {
      rows.push({
        key,
        title,
        detail: state + ' · ' + projectName(active),
        group: 'Commands',
        groupLabel: pairQuery ? 'Connect' : 'Rule',
        icon: Cable,
        rule: true,
        fixedTarget: true,
        score: 23,
        action: () => jump(active, panel),
      })
    }
    if (rows.length > resultLimit) return rows
  }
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
        toolIcons.has(id) || ['agent', 'task', 'message', 'tools', 'connect'].includes(id)
          ? active.name
          : 'Workspace',
      source: id === 'connect' ? 'connect completion rules' : id,
      context:
        id === 'connect' && q === 'connect'
          ? 'Type connect with two names, or add → after the sender to see recipients.'
          : undefined,
      icon:
        toolIcons.get(id) ??
        (id === 'connect'
          ? Cable
          : id === 'settings'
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
  if (q)
    collect({
      key: 'visual-workflow-builder',
      group: 'Commands',
      title: 'Workflow builder',
      icon: Workflow,
      detail: active.name,
      source: 'visual stages handoffs graph',
      action: () => jump(active, { kind: 'missions', tab: 'builder' }),
    })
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
    // Keep the default switcher and all single-chat pins unchanged. A
    // project pair appears under Agents or when searching the workspace.
    if (p === active && roster.has(p) && (section === 'All' || section === 'Agents')) {
      for (const pair of pairs) {
        const panel = splitChats(p, ...pair)
        add({
          key: JSON.stringify(['splitChats', panel.split?.address]),
          title: pair.map((w) => names.get(w.id) ?? w.name).join(' ↔ '),
          taggedTitle: true,
          group: 'Agents',
          groupLabel: 'Split chats',
          detail: project + ' · Pinned pair',
          source: 'split chats ' + pair.map((w) => w.id).join(' '),
          icon: Columns2,
          pin: true,
          fixedTarget: true,
          action: () => jump(p, panel),
        })
      }
    }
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
  // Keep the default command list usable in projects with many checkouts.
  if (q && files.length && (section === 'All' || section === 'Commands')) {
    const names = agentLabels(active.workers)
    const owners = new Map(uniqueById(active.workers).map((worker) => [worker.id, worker]))
    for (const pin of files) {
      const { worker, path, lines, branch } = pin
      const owner = owners.get(worker)
      const checkout = owner ? (names.get(worker) ?? owner.name) : 'Shared checkout'
      collect(
        {
          key: 'file:' + JSON.stringify(pin),
          filePin: pin,
          title: lines ? citationFor(path, lines.start, lines.end) : path,
          detail: [checkout, branch, projectName(active)].join(' · '),
          context: path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : undefined,
          source: lines ? 'pinned files locations lines ' + path + ':' + lines.start : 'pinned files',
          group: 'Commands',
          groupLabel: lines ? 'Pinned lines' : 'Pinned file',
          fixedTarget: true,
          pin: true,
          icon: FileText,
          action: () => jump(active, { kind: 'files', file: path, worker, filePin: pin }),
        },
        active.id,
      )
    }
  }
  if (restoreLayout && (q || section === 'Commands'))
    for (const layout of layouts)
      collect({
        key: 'layout:' + layout.id,
        revision: layout,
        title: layout.name,
        detail:
          'Saved layout · ' + layout.page + (layout.map?.view ? ' · ' + layerName(layout.map.view) : ''),
        group: 'Commands',
        fixedTarget: true,
        icon: PanelsTopLeft,
        action: () => restoreLayout(layout),
      })
  // Keep short chat and task searches uncluttered. A starter result
  // focuses its preview and leaves the current layout intact.
  const findStarters = terms.some((term) => /^(starters?|layouts?)$/.test(term))
  if (previewStarter && (findStarters || terms.length > 1) && (section === 'All' || section === 'Commands'))
    for (const name of starterNames) {
      if (!findStarters && !name.toLowerCase().startsWith(q)) continue
      collect({
        key: 'starter:' + name,
        title: name,
        detail: 'Preview starter layout',
        source: 'starters layouts',
        group: 'Commands',
        fixedTarget: true,
        icon: PanelsTopLeft,
        action: () => previewStarter(name),
      })
    }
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
  // Leave blank All suggestions and existing exact-name ties in place.
  if (
    (section === 'Commands' || (section === 'All' && q)) &&
    !active.activityStale &&
    !active.storageHold &&
    unique(projects, active.id) === active
  ) {
    const scope = previewScope(active)
    for (const { preset, detail, source } of quickPresets(presets, q, terms)) {
      collect(
        {
          key: JSON.stringify(['preset', scope, preset.id]),
          title: preset.name,
          group: 'Commands',
          groupLabel: 'Preview',
          detail: detail + ' · ' + projectName(active),
          source,
          revision: preset,
          fixedTarget: true,
          icon: preset.kind === 'team' ? UsersRound : UserRound,
          action: () =>
            jump(active, { kind: 'teams', id: preset.id, tab: 'preview', presetPreview: { preset, scope } }),
        },
        active.id,
      )
    }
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

function placeholder(section: string, { accounts, active }: Props) {
  const mixed = accounts?.some((a) => a?.id !== 'default')
  if (section === recentGroup) return mixed ? 'Recent thread or account…' : 'Search recent threads…'
  if (section === 'Agents') return mixed ? 'Name, role, goal, or account…' : 'Search by name, role, or goal…'
  if (section === 'Missions') return 'Goal, stage, or owner…'
  if (active.completionRules?.length) {
    if (section === 'Commands') return 'Try “rule paused”, a command, layout or preset…'
    if (section === 'All') return 'Projects, agents, goals, rules, tasks or commands…'
  }
  if (section === 'Commands') return 'Commands, layouts, team templates or role presets…'
  return 'Search projects, agents, goals, tasks, or commands…'
}

export function QuickOpen(props: Props) {
  const [sender, pick] = useState<Sender>()
  const connection = useMemo(
    () => props.connect && quickConnect(props.active, props.connect, sender),
    [props.active, props.connect, sender],
  )
  const { layouts } = useLayoutLibrary()
  const { pairs } = useSplitPins(props.active, props.accounts)
  const { pins: files, loading } = useQuickPins(
    unique(props.projects, props.active.id) === props.active ? props.active : undefined,
  )
  const [query, setQuery] = useState('')
  const [section, select] = useState<string>('All')
  const [selection, setSelection] = useState<Pick<Result, 'key' | 'fixedTarget' | 'revision'>>()
  const presets = useQuickPresets(
    props.active,
    !connection && (section === 'Commands' || (section === 'All' && !!query.trim())),
  )
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const deferred = useDeferredValue(query)
  const value = connection ? query : deferred
  function choose(from?: Sender) {
    pick(from)
    setQuery('')
    setSelection(undefined)
    input.current?.focus()
  }
  const tags = useMemo(() => projectTags(props.projects), [props.projects])
  const matches = useMemo<Result[]>(() => {
    if (!connection) return search(props, value, section, tags, layouts, pairs, files, presets)
    const q = value.trim().toLowerCase()
    const words = q.split(/\s+/)
    const rank = (name: string) => (name.toLowerCase() === q ? 2 : +name.toLowerCase().startsWith(q))
    return connection.entries
      .filter(({ text }) => words.every((word) => text.includes(word)))
      .sort((a, b) => rank(b.actor.name) - rank(a.actor.name))
      .map(({ key, actor, panel, worker, account, state }) => ({
        key,
        fixedTarget: true,
        title: actor.name,
        taggedTitle: true,
        worker,
        group: 'Agents',
        groupLabel: state,
        detail: worker.role,
        account,
        icon: Cable,
        action: () => (panel ? props.jump(props.active, panel) : choose(actor)),
      }))
  }, [connection, props, value, section, tags, layouts, pairs, files, presets])
  const results = matches.slice(0, resultLimit)
  // Keep the reviewed revision in memory, out of DOM keys and search text.
  const sameTarget = (row: Result) =>
    row.key === selection?.key &&
    (row.revision === selection.revision ||
      JSON.stringify(row.revision) === JSON.stringify(selection.revision))
  const index = results.findIndex(sameTarget)
  // An exact path can appear in a chat before the local pin lookup finishes.
  // Wait for the ranked list before fixing the default. Explicit keyboard and
  // pointer selections remain bound to the item that the user chose.
  const waiting =
    !connection &&
    loading &&
    !selection &&
    !(value === query && results[0]?.rule) &&
    !!query.trim() &&
    (section === 'All' || section === 'Commands')
  const stale =
    value === query && !!selection && index < 0 && (selection.fixedTarget || results[0]?.fixedTarget)
  const selected = stale || waiting ? -1 : Math.max(0, index)
  // Pin even the initial selection for exact targets. A refresh can retire
  // a thread, reorder runs, or replace a due revision.
  const first = !waiting && !selection && value === query && results[0]?.fixedTarget ? results[0] : undefined
  useLayoutEffect(() => {
    if (first) setSelection({ key: first.key, fixedTarget: true, revision: first.revision })
  }, [first])
  useLayoutEffect(() => {
    list.current?.children[selected]?.scrollIntoView({ block: 'nearest' })
  }, [selected, value, section, sender, results[selected]?.exchange])
  return (
    <div
      className="shade palette-shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.close()
      }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        guardEnterRepeat(e)
        if (e.target !== input.current || e.defaultPrevented) return
        if (sender && e.key === 'Backspace' && !query && !e.repeat) {
          e.preventDefault()
          choose()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          if (!results.length) return
          const down = e.key === 'ArrowDown'
          const from = selected < 0 && !down ? 0 : selected
          const next = (from + (down ? 1 : -1) + results.length) % results.length
          const { key, fixedTarget, revision } = results[next]
          setSelection({ key, fixedTarget, revision })
        } else if (e.key === 'Enter') {
          e.preventDefault()
          if (waiting) return
          if (value === query) results[selected]?.action()
          else {
            // Typing resets selection. A later arrow or pointer choice must
            // still match the new filter, even before deferred results commit.
            const current = search(props, query, section, tags, layouts, pairs, files, presets).slice(
              0,
              resultLimit,
            )
            const row = selection ? current.find(sameTarget) : current[0]
            row?.action()
          }
        }
      }}
    >
      <section
        className="palette"
        role="dialog"
        aria-label={connection ? 'Connect agents' : 'Quick search'}
        aria-modal="true"
        tabIndex={-1}
        data-active-layer="search"
        style={{ display: 'flex', flexDirection: 'column', maxHeight: '84dvh' }}
      >
        <div className="quick-input">
          {connection ? (
            <button
              className="quick-return"
              type="button"
              onClick={() => (sender ? choose() : props.run('palette'))}
              aria-label={sender ? 'Change sender' : 'Back to Quick search'}
            >
              <ArrowLeft size={17} />
            </button>
          ) : (
            <Search size={19} />
          )}
          <input
            autoFocus
            ref={input}
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-label={connection ? (sender ? 'Choose recipient' : 'Choose sender') : 'Search workspace'}
            aria-controls="quick-results"
            aria-activedescendant={results[selected] ? 'quick-' + selected : undefined}
            value={query}
            placeholder={
              connection ? (sender ? 'Choose recipient…' : 'Choose sender…') : placeholder(section, props)
            }
            onChange={(e) => {
              setQuery(e.target.value)
              setSelection(undefined)
            }}
          />
          {!connection && props.active.workers.length >= 2 && (
            <button
              type="button"
              className="quick-connect"
              onClick={() => props.run('connect')}
              aria-label="Connect agents"
              title="Connect agents or type connect followed by two names"
            >
              <Cable size={15} />
              <span>Connect</span>
            </button>
          )}
          <button onClick={props.close} aria-label="Close quick search">
            <kbd>Esc</kbd>
          </button>
        </div>
        {connection ? (
          <div className="quick-direction" role="status">
            <Cable size={15} />
            {sender ? (
              <>
                <bdi>{sender.name}</bdi>
                <ArrowRight size={14} />
                Recipient
              </>
            ) : (
              <strong>Connect agents</strong>
            )}
            <bdi className="quick-project">{props.active.name}</bdi>
          </div>
        ) : (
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
        )}
        {results.length > 0 && (stale || matches.length > resultLimit) && (
          <div className="quick-mission-note" role="status">
            {stale
              ? 'This selection changed. Choose a result again.'
              : 'Showing the first ' + resultLimit + ' matches. Narrow your search to find more.'}
          </div>
        )}
        <div
          ref={list}
          role="listbox"
          tabIndex={-1}
          id="quick-results"
          aria-label="Search results"
          aria-busy={waiting}
        >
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
                filePin,
                revision,
                rule,
              },
              i,
            ) => (
              <button
                role="option"
                data-file-pin={filePin ? true : undefined}
                data-quick-rule={rule}
                aria-label={filePin ? [title, detail, groupLabel].join(' · ') : undefined}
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
                  if ((e.movementX || e.movementY) && (key !== selection?.key || stale))
                    setSelection({ key, fixedTarget, revision })
                }}
              >
                <div className="quick-symbol">
                  {worker ? <Avatar size={28} skin={worker.skin} /> : <Icon size={17} />}
                </div>
                <div className="quick-text">
                  <strong
                    className={filePin ? 'quick-file-name' : undefined}
                    title={title}
                    style={taggedTitle ? { whiteSpace: 'normal', overflowWrap: 'anywhere' } : undefined}
                  >
                    {filePin ? (
                      <>
                        <bdi>{filePin.path.slice(filePin.path.lastIndexOf('/') + 1)}</bdi>
                        {filePin.lines && <span>{title.slice(filePin.path.length)}</span>}
                      </>
                    ) : (
                      title
                    )}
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
            {connection
              ? connection.empty
              : waiting
                ? 'Looking up pinned files…'
                : section === recentGroup
                  ? value.trim()
                    ? 'No matching recent threads.'
                    : 'Open a conversation to see it here in this tab.'
                  : section === 'Missions'
                    ? value.trim()
                      ? 'No matching missions. Try a goal, stage, or owner.'
                      : 'No mission runs or scheduled reviews due.'
                    : (section === 'All' || section === 'Commands') && /^connect\s/i.test(value.trimStart())
                      ? 'No matching pair. Type the sender’s name followed by → to see available recipients.'
                      : 'No matches. Try another name or phrase.'}
          </div>
        )}
        <div className="quick-footer">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> Navigate
          </span>
          <span>
            <kbd>↵</kbd>{' '}
            {connection
              ? sender
                ? 'Review connection'
                : 'Choose sender'
              : waiting
                ? 'Looking up pins…'
                : results[selected]?.rule
                  ? 'Review connection'
                  : 'Open'}
          </span>
          <button onClick={() => props.run('settings')}>
            Settings <ArrowRight size={13} />
          </button>
        </div>
      </section>
    </div>
  )
}
