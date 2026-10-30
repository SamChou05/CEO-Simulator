import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { pruneInboxAnswerDrafts } from './details/useInboxAnswerDraft'
import { codexStatus } from './codexStatus'
import { unique } from './records'
import { projectTags } from './projectLabels'
import { useScheduledReviews, ReviewCount } from './missions/ScheduledInbox'
import { ReplyFollowUp, useReplyFollowUp } from './ReplyFollowUp'
import { StorageAlert } from './StorageAlert'
import { SnapshotOrder } from './snapshotOrder.mjs'
import { request } from './request'
import '@fontsource-variable/inter/index.css'
import './style.css'
import {
  Activity,
  ArrowLeft,
  BookOpen,
  Pause,
  Play,
  Search,
  Blocks,
  Folder,
  FolderPlus,
  GitBranch,
  Inbox,
  LayoutGrid,
  List,
  ListChecks,
  MessagesSquare,
  PanelLeft,
  PanelRight,
  Plus,
  Minimize2,
  Settings,
  SquareTerminal,
  WifiOff,
  Workflow,
  X,
  Armchair,
  TriangleAlert,
} from 'lucide-react'
import { MissionFilter } from './missions/MissionFilter'
import { missionChoices } from './missions/missionChoices'
import type { MissionProject } from './missions/plan'
import { mapVisitKey } from './office/mapVisit'
import { mapMessage, type MapRequest } from './office/mapMessage'
import { useMissionMemory } from './missions/useMissionMemory'
import { Office } from './Office'
import { turnAccounts } from './TurnSettings'
import { FirstAssignment } from './FirstAssignment'
import { useFirstAssignment } from './useFirstAssignment'
import { Repo } from './Repo'
import { nextDecision, rankedDecisions } from './attention/decisions.mjs'
import { derivedIssuePanel } from './attention/workGate.mjs'
import { useFeedPrivacy } from './work/useFeedPrivacy'
import { useActivityHistory } from './work/useActivityHistory'
import { Feed, Work, isProjectPage, projectPages, titles } from './Work'
import type { Page, Go, Nav } from './Work'
import { OverviewReturn } from './overview/OverviewReturn'
const Details = lazy(() => import('./Details').then((module) => ({ default: module.Details })))
const TeamMap = lazy(() => import('./office/TeamMap').then((module) => ({ default: module.TeamMap })))
import { pruneQuota } from './usage/quotaObservation'
import type { Snapshot, Panel, Action, Project } from './types'
const Git = lazy(() => import('./Git').then((module) => ({ default: module.Git })))
import { PanelBoundary } from './PanelBoundary'
import { panelLabel, useModalFocus } from './ModalFocus'
import { QuickOpen } from './QuickOpen'
import { ThreadVisit, useRecentThreads } from './useRecentThreads'
const PreferencesPanel = lazy(() =>
  import('./PreferencesPanel').then((module) => ({ default: module.PreferencesPanel })),
)
import { isProjectTool, ToolPanel, ProjectTools, PinnedTool } from './ProjectTools'
import { groupId } from './ProjectGroups'
import { MissionsShortcut, ProjectTree, ResizeHandle } from './ProjectTree'
import {
  chord,
  commands,
  displayKey,
  shortcut,
  useSettings,
  type ViewFilters,
  type Command,
} from './preferences'
import { threadKey } from './attention/signals.mjs'
import { useDesktopNotifications } from './notifications/useDesktopNotifications'
import { useReplyTracking } from './office/unread'
import './workspace.css'
import './themes.css'

const projectIcons = { office: Armchair, map: Workflow, list: List }
const pages = [
  ['overview', LayoutGrid],
  ['inbox', Inbox],
  ['tasks', ListChecks],
  ['messages', MessagesSquare],
  ['activity', Activity],
] as const
const localReads = new Set([
  'previewThread',
  'attemptCommands',
  'reviewMissionSchedule',
  'checkPreview',
  'reviewIntegration',
  'readMoveCheckout',
  'changes',
  'diff',
  'listFiles',
  'readFile',
  'githubList',
  'githubDetail',
  'readQuota',
  'readRecovery',
  'readGroupAnswer',
  'reviewRecovery',
  'searchFiles',
])
type Frame = Panel & { project: string; frameId: string; eventText?: string }
// Frames retain their identity when the stack evicts its oldest entry.
// A hidden tool must not restart a read simply because its index changed.
const frame = (panel: Panel, project: Project): Frame => ({
  ...panel,
  project: project.id,
  frameId: crypto.randomUUID(),
  // Keep only the open event when a newer snapshot rolls it out of the window.
  ...(panel.kind === 'event' && { eventText: project.events.find((row) => row.id === panel.id)?.text }),
})
function App() {
  const ui = useSettings()
  const privacy = useFeedPrivacy()
  const { prefs, update: setPrefs } = ui
  const [requested, setRequested] = useState<ViewFilters & { page: Page }>()
  const [mapRequest, setMapRequest] = useState<MapRequest>()
  const [desk, setDesk] = useState<{ project: string; worker: string }>()
  const [searching, setSearching] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [width, setWidth] = useState(window.innerWidth)
  const [s, setSnapshot] = useState<Snapshot>()
  const [disconnected, setDisconnected] = useState(false)
  useLayoutEffect(() => pruneQuota(disconnected ? undefined : s?.accounts), [s, disconnected])
  const [selected, setSelected] = useState(() => localStorage.getItem('relay:project') || '')
  const [page, setPage] = useState<Page>(() => {
    if (prefs.start !== 'last') return prefs.start
    const saved = localStorage.getItem('relay:view')
    return isProjectPage(saved) ? saved : window.innerWidth < 700 ? 'list' : 'office'
  })
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 1010 && prefs.sidebar !== false)
  const [feedOverlay, setFeedOverlay] = useState(false)
  const [panels, setPanels] = useState<Frame[]>([])
  const [toast, setToast] = useState('')

  const [, update] = useState(0)
  const timer = useRef<number>(undefined)
  const [order] = useState(() => new SnapshotOrder())
  const projects = (s?.projects || [])
    .map((x) => {
      const name = prefs.projectViews[x.id]?.label
      if (disconnected && !x.demo) return { ...x, name: name || x.name, activityStale: true }
      return name ? { ...x, name } : x
    })
    .sort(
      (a, b) =>
        Number(!!prefs.projectViews[b.id]?.pin) - Number(!!prefs.projectViews[a.id]?.pin) ||
        Number(!!a.demo) - Number(!!b.demo),
    )
  const missions = useMissionMemory(projects)
  useReplyTracking(projects)
  const tags = projectTags(projects)
  const real = projects.filter((x) => !x.demo)
  const all = real.length ? real : projects
  const due = useScheduledReviews(all)
  const local = isProjectPage(page)
  const available = local ? projects : all
  const p = available.find((v) => v.id === selected) || all[0]
  // Keep the initial project selected if a later snapshot reorders the list.
  useEffect(() => {
    if (!selected && p) setSelected(p.id)
  }, [selected, p?.id])
  // Never render a saved panel or its draft with another project's action handler.
  const orphaned = !!s && panels.some((panel) => !projects.some((v) => v.id === panel.project))
  const visiblePanels = orphaned ? [] : panels
  const current = visiblePanels.at(-1)
  const contextual = current ? projects.find((v) => v.id === current.project) : p
  useEffect(() => {
    if (orphaned) setPanels([])
  }, [orphaned])
  const drawerProject = ['brief', 'thread'].includes(current?.kind || '') ? contextual : undefined
  const docked = prefs.dock && width >= 1120 && !!drawerProject
  // Follow the drawer that actually opened, including after agent creation
  // and Back. A late response to a dismissed form must never switch projects.
  useLayoutEffect(() => {
    if (!drawerProject) return
    if (drawerProject.id !== selected) choose(drawerProject.id)
    if (drawerProject.demo && !local && real.length) setPage('office')
  }, [drawerProject?.id, drawerProject?.demo, selected, local, real.length])
  const mobileSidebar = sidebar && !focusMode && width < 1010
  // Map has its own inspector. A temporary activity overlay never changes
  // the desktop sidebar preference used by Office and List.
  const overlayOnly = page === 'map' || width < 1240
  const showFeed = local && !focusMode && !docked && (overlayOnly ? feedOverlay : prefs.feed !== false)
  const layer =
    (searching && 'search') ||
    (current && !docked && 'panel') ||
    (mobileSidebar && 'sidebar') ||
    (showFeed && overlayOnly && 'feed') ||
    (docked && 'dock') ||
    null
  const focus = useModalFocus(layer, current)
  const follow = useReplyFollowUp(
    layer === 'panel' && current?.kind === 'issue' && panels.length === 1 ? current.frameId : undefined,
  )
  const first = useFirstAssignment(p, local && !layer, (id) => go({ kind: 'thread', id }))
  const threads = useRecentThreads(
    s && projects,
    contextual,
    current?.kind === 'thread' ? current.id : undefined,
  )
  const openIssues = all.flatMap((x) => x.issues.filter((i) => !i.closed))
  const repoInbox = p?.demo && real.length > 0
  const inboxScope = real.length ? 'Decisions across your repositories. Excludes the demo.' : 'Demo decisions'
  function notify(text: string) {
    clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 4800)
  }
  function acceptSnapshot(next: Snapshot) {
    pruneInboxAnswerDrafts(next.projects)
    missions.prune(next.projects)
    setSnapshot(next)
  }
  useEffect(() => {
    const es = new EventSource('/api/events')
    es.onmessage = (e) => {
      let next: Snapshot
      try {
        next = JSON.parse(e.data)
        if (!Array.isArray(next?.projects)) throw new Error('Snapshot unavailable')
      } catch {
        setDisconnected(true)
        return
      }
      if (!order.accept(e.lastEventId)) return
      setDisconnected(false)
      acceptSnapshot(next)
    }
    es.onerror = () => setDisconnected(true)
    const clock = setInterval(() => update((x) => x + 1), 20000)
    const resize = () => {
      setWidth(window.innerWidth)
      if (window.innerWidth < 1010) setSidebar(false)
      setFeedOverlay(false)
    }
    window.addEventListener('resize', resize)
    return () => {
      es.close()
      clearInterval(clock)
      window.removeEventListener('resize', resize)
    }
  }, [])
  useEffect(() => {
    document.title =
      (openIssues.length ? '(' + openIssues.length + ') ' : '') + (p?.name || 'Office') + ' · Relay'
  }, [openIssues.length, p?.name])
  useDesktopNotifications(s, (project, issue) => jump(project, { kind: 'issue', id: issue.id }))
  const history = useActivityHistory(all, page === 'activity' && !disconnected, notify)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !s || !p) return
      if (e.key === 'Escape') {
        if (searching) setSearching(false)
        else if (layer === 'sidebar') setSidebar(false)
        else if (layer === 'feed') setFeedOverlay(false)
        else if (current) setPanels((stack) => stack.slice(0, -1))
        else if (focusMode) setFocusMode(false)
        return
      }
      const combo = chord(e)
      if (!combo) return
      const action = commands.find((k) => shortcut(prefs, k) === combo)
      if (!action) return
      if (action === 'palette') {
        e.preventDefault()
        setSearching(!searching)
        return
      }
      if (searching || (current && !['thread', 'brief'].includes(current.kind))) return
      e.preventDefault()
      run(action)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  if (!s || !p || !contextual)
    return (
      <div className="loading">
        <img width="34" src="/relay.svg" />
        {disconnected ? 'Reconnecting to Relay…' : 'Opening Relay…'}
      </div>
    )
  async function refreshSnapshot(accept?: (snapshot: Snapshot) => boolean) {
    const before = order.serial
    try {
      const response = await fetch('/api/state', { cache: 'no-store' })
      if (!response.ok) throw new Error('Snapshot unavailable')
      const next = await response.json()
      if (!Array.isArray(next?.projects)) throw new Error('Invalid snapshot')
      if (accept && (order.serial !== before || !accept(next))) return false
      if (order.accept(response.headers.get('X-Relay-Snapshot'), before)) {
        acceptSnapshot(next)
      } else if (accept) return false
      return true
    } catch {
      return !accept && order.serial !== before
    }
  }
  const actionFor =
    (project: string): Action =>
    async (type, data) => {
      try {
        const result = await request(type, project, data)
        if (type === 'readGroupAnswer') {
          // The live stream may have gone down with the response. Refresh
          // the individual review links without dispatching another answer.
          // A missing report can mean the project is waiting for a save.
          if (!(await refreshSnapshot()) && result)
            notify('Saved report found. Refresh the workspace before reviewing individual questions.')
        } else if (!localReads.has(type) && !['history', 'listThreads'].includes(type)) {
          // A saved action stays authoritative even when the follow-up read fails.
          if (!(await refreshSnapshot()))
            notify('Action saved. Could not refresh the workspace. Waiting for a live update.')
        }
        return result
      } catch (e) {
        // A lost reply can mean every selected task already advanced.
        // Fetch the latest holds before restoring controls. Never auto-submit.
        const rejected = (e as { rejected?: boolean })?.rejected
        if (type === 'confirmMoveBriefs' || (type === 'confirmMoveBrief' && rejected)) await refreshSnapshot()
        if (type === 'confirmMoveBriefs' && !rejected) {
          notify('Confirmation status unknown. Check the selected tasks before trying again.')
          throw e
        }
        // The specialist review handles rejections inline without showing checkout paths.
        const inline = type === 'worker' && !!data?.specialistFor
        if (!inline && !localReads.has(type) && type !== 'retryStorage') notify((e as Error).message)
        throw e
      }
    }
  const act = actionFor(p.id)
  const scope = local ? missions.scope(p) : undefined
  const go: Go = (panel, project = p) => {
    // A desk is a workspace destination. Never push it onto the panel stack.
    if (panel.kind === 'desk') {
      const matches = projects.filter((x) => x.id === project.id)
      const agents = matches.length === 1 ? matches[0].workers.filter((w) => w.id === panel.id) : []
      if (agents.length !== 1 || agents[0].archived) {
        notify('This agent no longer has an active desk.')
        return
      }
      nav('office', project)
      setDesk({ project: project.id, worker: agents[0].id })
      return
    }
    setDesk(undefined)
    if (
      panel.kind === 'missions' &&
      !panel.id &&
      !panel.tab &&
      !panel.proposal &&
      !panel.github &&
      project.id === p.id &&
      scope
    )
      panel = { ...panel, id: scope.mission.id }
    setPanels([frame(panel, project)])
    setFeedOverlay(false)
    if (window.innerWidth < 1010) setSidebar(false)
  }
  const open = (panel: Panel) => {
    if (panel.kind === 'desk') return go(panel, contextual)
    const next = frame(panel, contextual)
    // Keep linked receipts on the path back to the draft. Sending a new
    // handoff from a task still closes the completed flow as usual.
    if (current?.returnToMove && panel.kind === 'message' && panel.id) next.returnToMove = true
    setPanels((stack) => {
      const top = stack.at(-1)
      const sent = current?.kind === 'message' && !current.id && panel.kind === 'message' && panel.id
      const created = current?.kind === 'worker' && (panel.kind === 'thread' || panel.kind === 'task')
      const delegated =
        current?.kind === 'task' &&
        !current.id &&
        current.source &&
        panel.kind === 'task' &&
        panel.id === current.source
      if (sent || created || delegated) {
        // The submitter may have left or switched projects before the response.
        if (top?.frameId !== current?.frameId) return stack
        // Do not return to an already submitted creation form on Back.
        const previous = stack.at(-2)
        if (
          (delegated || panel.kind === 'thread') &&
          previous?.kind === panel.kind &&
          previous.id === panel.id
        )
          return stack.slice(0, -1)
        return [...stack.slice(0, -1), next]
      }
      return [...stack.slice(-8), next]
    })
  }
  const close = () => setPanels([])
  function choose(id: string) {
    setSelected(id)
    try {
      localStorage.setItem('relay:project', id)
    } catch {
      // Keep the active project and destination panel together even at quota.
    }
    // On mobile the tree unmounts while navigating. Reveal a destination
    // here so reopening the sidebar also shows the selected project.
    const projectView = prefs.projectViews[id]
    const group = groupId(projectView)
    if (prefs.foldedGroups?.includes(group))
      ui.update({ foldedGroups: prefs.foldedGroups.filter((key) => key !== group) })
    if (projectView?.collapsed) ui.view(id, { collapsed: false })
  }
  const nav: Nav = (next, project) => {
    follow.clear()
    close()
    setMapRequest(undefined)
    setDesk(undefined)
    setRequested(undefined)
    setPage(next)
    if (project) choose(project.id)
    else if (!isProjectPage(next) && p.demo && real.length) choose(real[0].id)
    if (window.innerWidth < 1010) setSidebar(false)
    setFeedOverlay(false)
    if (isProjectPage(next)) {
      try {
        localStorage.setItem('relay:view', next)
      } catch {
        // Navigation and in-memory chat drafts still work at storage quota.
      }
    }
  }
  const openSavedView = (view: ViewFilters & { page: Page }) => {
    setSearching(false)
    nav(view.page)
    setRequested({ ...view })
  }
  const openProject = (id: string) => {
    if (window.matchMedia('(pointer: fine)').matches) first.focusProject.current = id
    choose(id)
    nav(page === 'map' ? 'map' : 'office')
  }
  const newKind = page === 'overview' ? 'repo' : page === 'messages' ? 'message' : 'task'
  const newItem = () => {
    if (newKind !== 'repo' && !local && real.length > 1) go({ kind: 'choose', tab: newKind })
    else go({ kind: newKind !== 'repo' && !p.workers.some((w) => !w.archived) ? 'worker' : newKind })
  }
  const toggleSidebar = () => {
    setFocusMode(false)
    const value = focusMode || !sidebar
    if (value && width < 1010) setFeedOverlay(false)
    setSidebar(value)
    if (width >= 1010) setPrefs({ sidebar: value })
  }
  const toggleFeed = () => {
    setFocusMode(false)
    if (docked) close()
    const value = !showFeed
    if (value && width < 1010) setSidebar(false)
    if (overlayOnly) setFeedOverlay(value)
    else setPrefs({ feed: value })
  }
  const jump = (project: Project, panel?: Panel) => {
    setSearching(false)
    if (!panel) {
      nav(local ? page : 'office', project)
      return
    }
    choose(project.id)
    if (!local && (project.demo || ['thread', 'brief'].includes(panel.kind))) setPage('office')
    go(panel, project)
  }
  const run = (key: Command) => {
    setSearching(false)
    switch (key) {
      case 'lastThread': {
        const target = threads.previous
        if (target) jump(target.project, { kind: 'thread', id: target.worker.id })
        else notify('No other recent thread in this tab.')
        break
      }
      case 'sidebar':
        toggleSidebar()
        break
      case 'feed':
        if (!local) nav('office')
        toggleFeed()
        break
      case 'focus':
        setFocusMode(!focusMode)
        break
      case 'workspace':
        go({ kind: 'settings', tab: 'workspace' }, contextual)
        break
      case 'map':
      case 'overview':
      case 'messages':
      case 'activity':
      case 'tasks':
      case 'inbox':
        nav(key)
        break
      case 'next': {
        const next = nextDecision(rankedDecisions(all))
        if (next) jump(next.project, { kind: 'issue', id: next.issue.id })
        else nav('inbox')
        break
      }
      case 'list':
        nav(local && page !== 'list' ? 'list' : 'office')
        break
      case 'theme':
        setPrefs({ theme: ui.theme === 'dark' ? 'light' : 'dark' })
        break
      case 'task':
      case 'message':
        if (!contextual.workers.some((w) => !w.archived)) go({ kind: 'worker' }, contextual)
        else
          go(
            {
              kind: key,
              worker: key === 'task' && current?.kind === 'thread' ? current.id : undefined,
              source: key === 'message' && current?.kind === 'thread' ? current.id : undefined,
            },
            contextual,
          )
        break
      case 'agent':
        go({ kind: 'worker' }, contextual)
        break
      case 'missions':
      case 'git':
      case 'terminal':
      case 'teams':
      case 'preview':
      case 'files':
      case 'tools':
      case 'github':
        go({ kind: key, worker: current?.kind === 'thread' ? current.id : undefined }, contextual)
        break
      case 'palette':
        setSearching(true)
        break
      default:
        go({ kind: key }, contextual)
    }
  }
  const back = () => setPanels((x) => x.slice(0, -1))
  const modal = (panel: Frame, index: number) => {
    if (panel.kind === 'issue' && panel.id) {
      const target = derivedIssuePanel(panel.id)
      if (target) panel = { ...panel, ...target }
    }
    const drawer = ['thread', 'brief'].includes(panel.kind)
    const depth = index + 1
    // Closing a receipt (or its linked question) must preserve the underlying draft.
    const inspecting =
      index > 0 && (panel.kind === 'incoming' || panels[index - 1].kind === 'incoming' || panel.returnToMove)
    const dismiss = inspecting ? back : close
    // Map navigation closes all panels. Never offer it over a hidden draft.
    const foreground = depth === panels.length && (layer === 'panel' || layer === 'dock')
    const message =
      foreground &&
      !index &&
      panel.kind === 'message' &&
      panel.id &&
      unique(projects, contextual.id) === contextual
        ? mapMessage(contextual, panel.id)
        : undefined
    const filter = message && missions.scope(contextual)
    const clearMission = !!message && !!filter && !filter.messages.has(message.id)
    const filteredRun =
      scope && contextual === p && panel.kind === 'task' && !panel.id
        ? missionChoices((p as MissionProject).missions).find((row) => row.mission === scope.mission)
        : undefined
    const detail = {
      // A late success should retire its own form without closing a newer one.
      retire: () => setPanels((stack) => stack.filter((entry) => entry.frameId !== panel.frameId)),
      foreground,
      activeMission:
        filteredRun && scope ? { name: filteredRun.name, participants: scope.participants } : undefined,
      peerAnswered: follow.forProject(contextual),
      mapLink: message?.from
        ? {
            clearMission,
            open: () => {
              const { id, from, to, at, kind } = message
              if (!from) return
              if (clearMission) missions.choose(contextual, '')
              nav('map', contextual)
              setMapRequest({
                project: contextual.id,
                demo: !!contextual.demo,
                frame: panel.frameId,
                id,
                from,
                to,
                at,
                kind,
              })
            },
          }
        : undefined,
      p: contextual,
      activityHistory: panel.lookupEvent ? history[contextual.id] : undefined,
      // The panel stack shares a project. Replace it when following a
      // project result so hidden forms cannot change their action target.
      openNoteLink: (projectId: string, kind: 'brief' | 'message', id: string) => {
        const matches = projects.filter((project) => project.id === projectId)
        if (matches.length !== 1 || matches[0].demo || projectId === contextual.id) return
        const target = matches[0]
        const rows = kind === 'brief' ? target.notes : target.messages
        if (rows.filter((row) => row.id === id).length === 1) go({ kind, id }, target)
      },
      openProjectTask: (projectId: string, taskId: string) => {
        const matches = projects.filter((project) => project.id === projectId)
        if (matches.length === 1 && matches[0].tasks.filter((t) => t.id === taskId).length === 1)
          go({ kind: 'task', id: taskId }, matches[0])
      },
      snapshot: { ...s, projects },
      panel,
      parentPanel: panels[index - 1],
      act: actionFor(contextual.id),
      refreshSnapshot,
      open,
      close,
    }
    const dock = drawer && docked && depth === panels.length
    return (
      <div
        key={panel.frameId}
        className={'shade ' + (drawer ? 'drawer ' : '') + (dock ? 'docked ' : '') + 'panel-' + panel.kind}
        style={{ display: depth === panels.length ? 'flex' : 'none' }}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) dismiss()
        }}
      >
        <div
          className="modal"
          role="dialog"
          aria-label={panelLabel(panel, contextual)}
          aria-modal={!dock}
          aria-description={
            panel.kind === 'terminal'
              ? 'Press Shift+Escape to move from terminal input to Close terminal.'
              : undefined
          }
          tabIndex={-1}
          data-active-layer={depth === panels.length ? (dock ? 'dock' : 'panel') : undefined}
        >
          {dock && <ResizeHandle ui={ui} side="chat" />}
          {index > 0 && (
            <button className="back" onClick={back}>
              <ArrowLeft size={14} />
              Back
            </button>
          )}
          <PanelBoundary close={index ? back : close}>
            <Suspense fallback={<div className="blank">Opening…</div>}>
              {panel.kind === 'choose' ? (
                <div className="utility">
                  <h2>
                    Choose a project
                    <button className="icon-btn" aria-label="Close project picker" onClick={close}>
                      <X size={18} />
                    </button>
                  </h2>
                  {real.map((project) => (
                    <button
                      className="quick-path"
                      key={project.id}
                      onClick={() => {
                        choose(project.id)
                        go(
                          { kind: project.workers.some((w) => !w.archived) ? panel.tab! : 'worker' },
                          project,
                        )
                      }}
                    >
                      <Folder size={16} />
                      {project.name}
                      <small>{project.cwd}</small>
                    </button>
                  ))}
                </div>
              ) : panel.kind === 'repo' ? (
                <Repo projects={projects} openProject={openProject} act={act} close={close} />
              ) : panel.kind === 'settings' ? (
                <PreferencesPanel
                  {...detail}
                  ui={ui}
                  s={s}
                  initial={panel.tab}
                  openProjectThread={(projectId, workerId) => {
                    const target = unique(projects, projectId)
                    if (target && !target.demo && unique(target.workers, workerId))
                      go({ kind: 'thread', id: workerId }, target)
                  }}
                  originalName={s.projects.find((x) => x.id === contextual.id)!.name}
                  close={index ? back : close}
                />
              ) : panel.kind === 'tools' ? (
                <ProjectTools
                  p={contextual}
                  projects={projects.filter((x) => !x.demo || contextual.demo || prefs.showDemo)}
                  worker={panel.worker}
                  ui={ui}
                  jump={jump}
                  close={close}
                />
              ) : isProjectTool(panel.kind) ? (
                <ToolPanel
                  {...detail}
                  actFor={actionFor}
                  snapshot={{ ...s, projects }}
                  jump={jump}
                  close={index ? back : close}
                />
              ) : panel.kind === 'git' ? (
                <Git {...detail} />
              ) : panel.kind === 'event' ? (
                <div className="utility">
                  <h2>
                    Activity
                    <button className="icon-btn" aria-label="Close activity" onClick={close}>
                      <X size={18} />
                    </button>
                  </h2>
                  {contextual.events.find((e) => e.id === panel.id)?.text ??
                    panel.eventText ??
                    history[contextual.id]?.find((e) => e?.id === panel.id && typeof e.text === 'string')
                      ?.text ??
                    'This activity is no longer available.'}
                </div>
              ) : (
                <Details {...detail} close={panel.onWorkerCreated ? back : dismiss} />
              )}
              {detail.foreground && threads.visit && <ThreadVisit visit={threads.visit} />}
            </Suspense>
          </PanelBoundary>
        </div>
      </div>
    )
  }
  const runtime = codexStatus(s)
  const loginNotice = s.loginReviewError
    ? 'Relay couldn’t save a sign-in hold. Check local storage before restarting.'
    : s.loginReview || s.accounts?.some((account) => account.loginReview)
      ? 'Work is on hold for a Codex account until you confirm its sign-in.'
      : undefined
  const assignment = local && (
    <FirstAssignment
      key={p.id}
      p={p}
      state={first}
      act={act}
      queue={codexStatus(s, {}).queue}
      account={s.accounts?.find((a) => a.id === 'default')?.name}
      add={() => go({ kind: 'worker' })}
      discover={() => go({ kind: 'discover' })}
    />
  )
  const starter = !scope && first.eligible && assignment
  return (
    <div className="app" {...focus}>
      {sidebar && !focusMode && (
        <>
          <div className="nav-shade" onClick={() => setSidebar(false)} />
          <aside
            className="sidebar"
            aria-label="Workspace navigation"
            role={mobileSidebar ? 'dialog' : undefined}
            aria-modal={mobileSidebar || undefined}
            tabIndex={mobileSidebar ? -1 : undefined}
            data-active-layer={mobileSidebar ? 'sidebar' : undefined}
          >
            <div className="brand">
              <img src="/relay.svg" width={30} height={30} />
              Relay
              <button className="icon-btn" onClick={toggleSidebar} title="Hide sidebar">
                <PanelLeft size={17} />
              </button>
            </div>
            <button className="open-search" onClick={() => setSearching(true)}>
              <Search size={16} />
              Quick search{shortcut(prefs, 'palette') && <kbd>{displayKey(shortcut(prefs, 'palette'))}</kbd>}
            </button>
            <nav>
              {pages.map(([id, Icon]) => {
                const link = (
                  <button
                    key={id}
                    className={page === id ? 'selected' : ''}
                    aria-description={id === 'inbox' ? inboxScope : undefined}
                    onClick={() => nav(id)}
                  >
                    <Icon size={17} />
                    {id === 'inbox' && repoInbox ? 'Repository inbox' : titles[id]}
                    {id === 'inbox' && !!openIssues.length && <em>{openIssues.length}</em>}
                    {id === 'inbox' && <ReviewCount count={due.length} />}
                  </button>
                )
                // Keep sidebar activity within reach from compact navigation.
                if (id !== 'activity' || !local || !mobileSidebar || width > 355) return link
                return (
                  <div className="inline mobile-activity" key={id}>
                    {link}
                    <button aria-label="Activity sidebar" onClick={toggleFeed}>
                      <PanelRight size={15} /> Sidebar
                    </button>
                  </div>
                )
              })}
              <MissionsShortcut p={p} go={go} />
            </nav>
            <div className="projects-title">
              Projects
              <button title="Open repository" className="icon-btn" onClick={() => go({ kind: 'repo' })}>
                <Plus size={17} />
              </button>
            </div>
            <ProjectTree
              accounts={turnAccounts(s)}
              projects={projects}
              current={p}
              page={page}
              go={go}
              nav={nav}
              ui={ui}
              activeThread={
                current?.kind === 'thread' && current.id ? threadKey(contextual, current.id) : undefined
              }
            />
            <ResizeHandle ui={ui} side="sidebar" />
            <div className="side-bottom">
              <button onClick={() => go({ kind: 'repo' })}>
                <FolderPlus size={17} />
                Open repository
              </button>
              <button onClick={() => go({ kind: 'settings' })}>
                <Settings size={17} />
                Settings
              </button>
              <button className="connection" onClick={() => go({ kind: 'settings', tab: 'account' })}>
                <SquareTerminal size={16} />
                {disconnected ? 'Relay reconnecting' : runtime.label}
                <i className={'dot ' + (disconnected || runtime.queue ? 'blocked' : 'working')} />
              </button>
            </div>
          </aside>
        </>
      )}
      <main>
        <header>
          {(!sidebar || focusMode) && (
            <button className="icon-btn" title="Show sidebar" onClick={toggleSidebar}>
              <PanelLeft size={18} />
            </button>
          )}
          {(!sidebar || focusMode) && (
            <button className="icon-btn search-short" onClick={() => setSearching(true)} title="Quick search">
              <Search size={17} />
            </button>
          )}
          <div className="workspace-heading">
            <h1
              title={local ? p.cwd : undefined}
              aria-label={local && tags.has(p.id) ? p.name + ' · ' + tags.get(p.id) : undefined}
            >
              {local ? p.name : titles[page]}
            </h1>
            {local && tags.has(p.id) && (
              <bdi className="project-tag" title={p.cwd}>
                {tags.get(p.id)}
              </bdi>
            )}
            {p.demo && (
              <span className="demo-scope" title="Example project">
                Demo
              </span>
            )}
          </div>
          {local ? (
            <>
              <span className="branch">
                <GitBranch size={14} />
                {p.branch}
              </span>
              <b className="vr" />
              <button className="brief-btn" onClick={() => go({ kind: 'brief' })} title="Project brief">
                <BookOpen size={16} />
                <span>Project brief</span>
              </button>
            </>
          ) : (
            !p.demo && (
              <span className="branch">{all.length + (all.length === 1 ? ' project' : ' projects')}</span>
            )
          )}
          <OverviewReturn page={page} project={p} projects={projects} tags={tags} nav={nav} />
          <div className="spacer" />
          {(!sidebar || focusMode) && (openIssues.length > 0 || due.length > 0) && page !== 'inbox' && (
            <button
              className="shortcut-inbox"
              title="Open inbox"
              aria-label={[
                repoInbox ? 'Open repo inbox' : 'Open inbox',
                openIssues.length &&
                  openIssues.length + (openIssues.length === 1 ? ' decision' : ' decisions'),
                due.length && due.length + (due.length === 1 ? ' scheduled review' : ' scheduled reviews'),
              ]
                .filter(Boolean)
                .join(' · ')}
              aria-description={inboxScope}
              onClick={() => nav('inbox')}
            >
              {repoInbox ? <span>Repo inbox</span> : <Inbox size={16} />}
              {!!openIssues.length && <em>{openIssues.length}</em>}
              <ReviewCount count={due.length} />
            </button>
          )}
          <button
            className="brief-btn tools-entry"
            title="Project tools"
            aria-label="Project tools"
            onClick={() => go({ kind: 'tools' })}
          >
            <Blocks size={16} />
            <span>Tools</span>
          </button>
          {local && <PinnedTool p={p} prefs={prefs} open={go} />}
          {focusMode && (
            <button className="icon-btn" title="Leave focus mode" onClick={() => setFocusMode(false)}>
              <Minimize2 size={16} />
            </button>
          )}
          <div className="workspace-actions">
            {local && (
              <div className="seg view">
                {projectPages.map((id) => {
                  const Icon = projectIcons[id]
                  return (
                    <button
                      key={id}
                      title={titles[id]}
                      aria-label={titles[id]}
                      aria-pressed={page === id}
                      className={page === id ? 'chosen' : ''}
                      onClick={() => nav(id)}
                    >
                      <Icon size={16} />
                      <span>{titles[id]}</span>
                    </button>
                  )
                })}
              </div>
            )}
            {local && !p.demo && (
              <button
                className="icon-btn"
                title={p.paused ? 'Resume project queue' : 'Pause new assignments and deliveries'}
                onClick={() =>
                  act('pause', { paused: !p.paused, expectedRevision: p.queueRevision ?? 0 }).catch(() => {})
                }
              >
                {p.paused ? <Play size={17} /> : <Pause size={17} />}
              </button>
            )}
            <button
              className="btn primary new"
              title={
                page === 'overview'
                  ? 'Open repository'
                  : (local || real.length <= 1) && !p.workers.some((w) => !w.archived)
                    ? 'Add agent'
                    : page === 'messages'
                      ? 'New message'
                      : 'New task'
              }
              onClick={newItem}
            >
              <Plus size={17} />
              <span>
                {page === 'overview'
                  ? 'Open repository'
                  : (local || real.length <= 1) && !p.workers.some((w) => !w.archived)
                    ? 'Add agent'
                    : page === 'messages'
                      ? 'New message'
                      : 'New task'}
              </span>
            </button>
            {local && (
              <button
                className={'icon-btn toggle-feed ' + (showFeed ? 'on' : '')}
                onClick={toggleFeed}
                title="Toggle activity"
                aria-pressed={showFeed}
              >
                <PanelRight size={18} />
              </button>
            )}
          </div>
        </header>
        <StorageAlert projects={projects} actionFor={actionFor} />
        {ui.unsaved && (
          <div className="offline" role="alert">
            Browser storage is full or unavailable. Workspace preferences may be lost on reload.
          </div>
        )}
        {disconnected ? (
          <div className="offline" role="status">
            <WifiOff size={16} />
            Lost connection to Relay. Showing the last known state while reconnecting…
          </div>
        ) : loginNotice ? (
          <div className="offline">
            <span role={s.loginReviewError ? 'alert' : 'status'}>{loginNotice}</span>
            <button className="connection-guide" onClick={() => open({ kind: 'settings', tab: 'account' })}>
              Review account
            </button>
          </div>
        ) : p.demo ? (
          local && (
            <div className="demo-note">
              Demo agents are simulated.
              <button className="link" onClick={() => go({ kind: 'repo' })}>
                Open a repository
              </button>
            </div>
          )
        ) : (
          runtime.banner && (
            <div className="offline">
              <WifiOff size={16} />
              <span role="status">{runtime.banner}</span>
              <button className="connection-guide" onClick={() => open({ kind: 'settings', tab: 'account' })}>
                How to connect
              </button>
            </div>
          )
        )}
        {p.paused && (
          <div className="offline">
            New assignments and messages are paused in {p.name}. Active turns continue.
            <button
              onClick={() =>
                act('pause', { paused: false, expectedRevision: p.queueRevision ?? 0 }).catch(() => {})
              }
            >
              Resume queue
            </button>
          </div>
        )}
        {follow.target && (
          <ReplyFollowUp
            key={JSON.stringify([follow.target.project, follow.target.reply])}
            active={!layer}
            target={follow.target}
            projects={projects}
            tags={tags}
            go={go}
            clear={follow.clear}
          />
        )}
        {local && (
          <MissionFilter
            p={p}
            scope={scope}
            choose={(id) => missions.choose(p, id)}
            open={(panel) => go(panel, p)}
            inspect={
              scope && (!p.demo || !real.length)
                ? (page) =>
                    openSavedView({
                      page,
                      selection: 'all',
                      filter: 'All',
                      agent: '',
                      query: '',
                      runs: [{ project: p.id, mission: scope.mission.id }],
                    })
                : undefined
            }
          />
        )}
        {!first.eligible && first.draft && assignment}
        <div className="desk-space">
          {page === 'office' ? (
            <Office
              accounts={turnAccounts(s)}
              starter={starter}
              key={p.id}
              reveal={
                desk?.project === p.id ? { worker: desk.worker, done: () => setDesk(undefined) } : undefined
              }
              p={p}
              open={go}
              act={act}
              ui={ui}
              scope={scope}
              focusMode={focusMode}
              toggleFocus={() => setFocusMode(!focusMode)}
            />
          ) : page === 'map' ? (
            <Suspense
              fallback={
                <div className="blank" role="status">
                  Opening map…
                </div>
              }
            >
              <TeamMap
                request={mapRequest}
                onRequestHandled={(found) => {
                  setMapRequest(undefined)
                  if (!found) notify('This connection is no longer available on the Map.')
                }}
                accounts={turnAccounts(s)}
                key={mapVisitKey(p, scope)}
                p={p}
                open={go}
                scope={scope}
                starter={starter}
                motion={prefs.motion}
              />
            </Suspense>
          ) : (
            <Work
              snapshot={s}
              starter={starter}
              capacity={s.workspaceCapacity}
              act={act}
              due={due}
              ui={ui}
              scope={scope}
              requested={requested}
              key={page === 'list' ? page + p.id : page}
              page={page}
              projects={all}
              p={p}
              nav={nav}
              go={go}
              history={history}
            />
          )}
          {showFeed && overlayOnly ? (
            <div
              className="feed-shade"
              role="dialog"
              aria-label="Activity"
              aria-modal="true"
              tabIndex={-1}
              data-active-layer="feed"
              onClick={(e) => {
                if (e.target === e.currentTarget) setFeedOverlay(false)
              }}
            >
              <button className="icon-btn" aria-label="Close activity" onClick={() => setFeedOverlay(false)}>
                <X size={18} />
              </button>
              <Feed p={p} go={go} nav={nav} privacy={privacy} />
            </div>
          ) : (
            showFeed && <Feed p={p} go={go} nav={nav} privacy={privacy} />
          )}
        </div>
      </main>
      {visiblePanels.map(modal)}
      {searching && (
        <QuickOpen
          accounts={turnAccounts(s)}
          recent={threads.recent}
          previous={threads.previous}
          openSavedView={openSavedView}
          projects={projects.filter((x) => !x.demo || p.demo || prefs.showDemo)}
          active={contextual}
          prefs={prefs}
          run={run}
          jump={jump}
          close={() => setSearching(false)}
        />
      )}
      {toast && (
        <button
          className="toast"
          role="alert"
          tabIndex={layer && layer !== 'dock' ? -1 : 0}
          onClick={() => setToast('')}
        >
          <TriangleAlert size={17} />
          {toast}
          <X size={14} />
        </button>
      )}
    </div>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
