import PasteLimit from './PasteLimit'
import { SpriteRoster } from './SpriteRoster'
import { FrontendSurface } from './frontends/Surface'
import { Activity } from 'react'
import { CodingPaneContext } from './panes/codingContext'
import WorkspaceSlot from './panes/WorkspaceSlot'
import { OpenPanes, usePaneMode } from './panes/entry'
import { Switcher } from './desks/Switcher'
import { initialDestination, rememberDesk } from './desks/data'
import type { Destination } from './desks/types'
import {
  DesignContext,
  DesignSlot,
  DesignStyle,
  DesignReview,
  useWorkspaceDesign,
} from './design/WorkspaceDesign'
import { SavedPrompts } from './SavedPrompts'
import { onDemand } from './onDemand'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { pruneInboxAnswerDrafts } from './details/useInboxAnswerDraft'
import { codexStatus } from './codexStatus'
import { unique, uniqueById } from './records'
import { projectTags } from './projectLabels'
import { useScheduledReviews, ReviewCount } from './missions/ScheduledInbox'
import { ReplyFollowUp, useReplyFollowUp } from './ReplyFollowUp'
import { StorageAlert } from './StorageAlert'
import { SnapshotOrder } from './snapshotOrder.mjs'
import { request } from './request'
import '@fontsource-variable/inter/index.css'
import './style.css'
import {
  ArrowLeft,
  BookOpen,
  Files,
  Pause,
  Play,
  Search,
  Blocks,
  Folder,
  FolderPlus,
  GitBranch,
  Inbox,
  List,
  MessageSquare,
  PanelLeft,
  PanelRight,
  Plus,
  Minimize2,
  Settings,
  SquareSlash,
  SquareTerminal,
  WifiOff,
  Workflow,
  X,
  Armchair,
  TriangleAlert,
} from 'lucide-react'
import { MissionFilter } from './missions/MissionFilter'
import { missionChoices } from './missions/missionChoices'
import type { Mission, MissionProject } from './missions/plan'
import { captureMapView, mapVisitKey, missionMapTarget, type MapDestination } from './office/mapVisit'
import { mapMessage } from './office/mapMessage'
import { taskTrace } from './office/taskTrace'
import { useMissionMemory } from './missions/useMissionMemory'
import { Office } from './Office'
import { turnAccounts } from './TurnSettings'
import { FirstAssignment } from './FirstAssignment'
import { useFirstAssignment } from './useFirstAssignment'
import { OrbitGuide } from './OrbitGuide'
import { Repo } from './Repo'
import { nextDecision, rankedDecisions } from './attention/decisions.mjs'
import { derivedIssuePanel } from './attention/workGate.mjs'
import { useFeedPrivacy } from './work/useFeedPrivacy'
import { useActivityHistory } from './work/useActivityHistory'
import { Feed, Work, isProjectPage, projectPages, titles } from './Work'
import type { Page, Go } from './Work'
import { OverviewReturn } from './overview/OverviewReturn'
import { LazyDetails as Details } from './details/LazyDetails'
const DeskHome = onDemand(
  async () => ({ default: (await import('./desks/DeskHome')).DeskHome }),
  'Opening workspace…',
)
const SplitChats = onDemand(() => import('./details/SplitChats'))
const TeamMap = onDemand(
  async () => ({ default: (await import('./office/TeamMap')).TeamMap }),
  'Opening map…',
)
import { pruneQuota } from './usage/quotaObservation'
import type { Snapshot, Panel, Action, Project } from './types'
const Git = onDemand(async () => ({ default: (await import('./Git')).Git }))
import { PanelBoundary } from './PanelBoundary'
import { panelLabel, useModalFocus } from './ModalFocus'
import { useDraftDeparture } from './useDraftDeparture'
import { QuickOpen } from './QuickOpen'
import { applyLayout, matchesSavedLayout, type Layout } from './workspaceLayoutsStore'
import { LayoutSwitcher } from './LayoutSwitcher'
import { useReopenChat } from './useReopenChat'
import { useRecentThreads } from './useRecentThreads'
const PreferencesPanel = onDemand(async () => ({
  default: (await import('./PreferencesPanel')).PreferencesPanel,
}))
import { isProjectTool, ToolPanel, ProjectTools, PinnedTool, TerminalPanel } from './ProjectTools'
import { WorkspaceShortcuts, type LaunchShortcut } from './WorkspaceShortcuts'
import { useWorkspaceTerminal } from './useWorkspaceTerminal'
import { PinnedChats } from './PinnedChats'
import { usePinnedFiles, type PanelFrame as Frame } from './usePinnedFiles'
import { ToolDock } from './ToolDock'
import { FilesDivider, useFilesDock } from './FilesDock'
import { groupId } from './ProjectGroups'
import { SidebarThreads } from './SidebarThreads'
import { WorkspaceNav } from './WorkspaceNav'
import { ProjectTree, ResizeHandle } from './ProjectTree'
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
import { nextAgent } from './attention/nextAgent'
import { useDesktopNotifications } from './notifications/useDesktopNotifications'
import { useReplyTracking } from './office/unread'
import './workspace.css'
import './themes.css'

const projectIcons = { office: Armchair, map: Workflow, list: List }
const localReads = new Set([
  'previewThread',
  'attemptCommands',
  'reviewMissionSchedule',
  'checkPreview',
  'previewClaudeCode',
  'previewClaudePatch',
  'reviewIntegration',
  'previewIntegration',
  'readMoveCheckout',
  'changes',
  'diff',
  'listFiles',
  'readFile',
  'previewPullDelivery',
  'githubList',
  'githubDetail',
  'readQuota',
  'readRecovery',
  'readGroupAnswer',
  'reviewRecovery',
  'searchFiles',
])
// Frames retain their identity when the stack evicts its oldest entry.
// A hidden tool must not restart a read simply because its index changed.
const frame = (panel: Panel, project: Project): Frame => ({
  ...panel,
  project: project.id,
  frameId: crypto.randomUUID(),
  // Keep only the open event when a newer snapshot rolls it out of the window.
  ...(panel.kind === 'event' && { eventText: project.events.find((row) => row.id === panel.id)?.text }),
})
// A reversible shortcut visit can be replaced by a tool selection or a
// receipt. Keep its navigation lifetime out of persisted draft identities.
const visits = new WeakSet<Frame>()
function rememberedLocation(key: 'relay:project' | 'relay:view') {
  try {
    return localStorage.getItem(key)
  } catch {
    // Use the normal first-visit defaults when browser storage is blocked.
    return null
  }
}

const PaneShell = onDemand(() => import('./panes/Shell'), 'Opening panes…')
const Popout = onDemand(async () => ({ default: (await import('./panes/Shell')).Popout }), 'Opening tab…')

function App() {
  const [destination, setDestination] = useState(initialDestination)
  const mode = usePaneMode(destination)
  const coding = destination === 'coding'
  const [visitedDesks, markVisited] = useState(!coding)
  function selectDesk(next: Destination) {
    rememberDesk(next)
    setDestination(next)
    setSidebarOverlay(false)
    if (next !== 'coding') markVisited(true)
  }
  const ui = useSettings()
  const privacy = useFeedPrivacy()
  const { prefs, update: setPrefs } = ui
  const [requested, setRequested] = useState<ViewFilters & { page: Page }>()
  const [mapRequest, setMapRequest] = useState<MapDestination>()
  const [desk, setDesk] = useState<{ project: string; worker: string }>()
  const [searching, setSearching] = useState<boolean | 'connect'>(false)
  const [prompts, setPrompts] = useState(false)
  const [focusMode, setFocusMode] = useState(false)
  const [width, setWidth] = useState(window.innerWidth)
  const [s, setSnapshot] = useState<Snapshot>()
  const customName = s?.customSpaces?.find(({ id }) => id === destination)?.name
  useEffect(() => {
    if (s && destination.startsWith('custom-') && !customName) selectDesk('today')
  }, [s, customName, destination])
  const [disconnected, setDisconnected] = useState(false)
  useLayoutEffect(() => pruneQuota(disconnected ? undefined : s?.accounts), [s, disconnected])
  const [selected, setSelected] = useState(() => rememberedLocation('relay:project') || '')
  const [page, setPage] = useState<Page>(() => {
    if (prefs.start !== 'last') return prefs.start
    const saved = rememberedLocation('relay:view')
    return isProjectPage(saved) ? saved : window.innerWidth < 700 ? 'list' : 'office'
  })
  // Only the narrow overlay belongs to this tab. Resizing never changes
  // the desktop layout saved in preferences or restored by another tab.
  const [sidebarOverlay, setSidebarOverlay] = useState(false)
  const sidebar = width < 1010 ? sidebarOverlay : prefs.sidebar !== false
  const [feedOverlay, setFeedOverlay] = useState(false)
  const [panels, setPanels] = useState<Frame[]>([])
  const [toast, setToast] = useState('')
  const noticeOwner = useRef<string>(undefined)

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
  const design = useWorkspaceDesign(undefined, p?.id)
  const showFrontend = !!design.frontend.preview || (!!design.frontend.active && page === 'office')
  // Keep the initial project selected if a later snapshot reorders the list.
  useEffect(() => {
    if (!selected && p) setSelected((id) => id || p.id)
  }, [selected, p?.id])
  const files = usePinnedFiles(projects, p)
  // A temporary Files dialog must also retire when its pinned checkout
  // disappears, even if another checkout now has the same project id.
  const orphaned =
    !!s &&
    panels.some((panel) =>
      panel.peekFiles
        ? !files.held.some(({ frame }) => frame.frameId === panel.frameId)
        : !projects.some((v) => v.id === panel.project),
    )
  const visiblePanels = orphaned ? [] : panels
  const filePanes = files.held.filter(
    ({ frame }) => !visiblePanels.some((entry) => entry.frameId === frame.frameId),
  )
  const current = visiblePanels.at(-1)
  useReopenChat(s, current, prefs.reopenChat && prefs.start === 'last', (project, panel) => {
    setSelected(project.id)
    setPanels([frame(panel, project)])
  })
  const contextual = current ? projects.find((v) => v.id === current.project) : p
  const departure = useDraftDeparture(s, current)
  const launcher = current?.kind === 'tools' && visits.has(current)
  useEffect(() => {
    if (orphaned) setPanels([])
  }, [orphaned])
  const drawerProject = ['brief', 'thread'].includes(current?.kind || '') ? contextual : undefined
  const mainChat = prefs.mainChat && current?.kind === 'thread'
  const docked = mainChat || (prefs.dock && width >= 1120 && !!drawerProject)
  const terminal = useWorkspaceTerminal(projects, p, width)
  const fileDock = useFilesDock(p?.id)
  // Never put a second modal over a user's work merely because the
  // viewport shrank. Once unobstructed, keep the checkout in a dialog.
  useLayoutEffect(() => {
    if (!terminal.view || terminal.fits || searching || current || !p) return
    const { worker, cwd, path } = terminal.view
    const terminalCheckout = { root: cwd ?? path, cwd: path }
    setPanels([frame({ kind: 'terminal', worker, terminalCheckout }, p)])
    terminal.close()
  }, [terminal.view, terminal.fits, searching, current, p?.id])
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
  const overlayOnly = page === 'map' || width < 1240 || !!files.active
  // Leave the composer room in an untouched checkout. An explicit panel
  // preference always wins, even when switching between repositories.
  const desktopFeed =
    prefs.feed ??
    (!!p &&
      (p.workers.length > 0 ||
        p.tasks.length > 0 ||
        p.messages.length > 0 ||
        p.issues.length > 0 ||
        p.events.length > 1 ||
        p.events.some((event) => event.kind !== 'project')))
  const showFeed = local && !focusMode && !docked && (overlayOnly ? feedOverlay : desktopFeed)
  const layer =
    (departure.dialog && 'departure') ||
    (searching && 'search') ||
    (current && !docked && 'panel') ||
    (mobileSidebar && 'sidebar') ||
    (showFeed && overlayOnly && 'feed') ||
    (docked && 'dock') ||
    null
  const focus = useModalFocus(coding ? layer : null, coding ? current : undefined)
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
  function notify(text: string, owner?: string) {
    noticeOwner.current = owner
    clearTimeout(timer.current)
    setToast(text)
    timer.current = window.setTimeout(() => setToast(''), 4800)
  }
  function acceptSnapshot(next: Snapshot) {
    pruneInboxAnswerDrafts(next)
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
      setSidebarOverlay(false)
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
    if (!coding) {
      document.title = (customName ?? destination[0].toUpperCase() + destination.slice(1)) + ' · Relay'
      return
    }
    document.title =
      (openIssues.length ? '(' + openIssues.length + ') ' : '') + (p?.name || 'Office') + ' · Relay'
  }, [openIssues.length, p?.name, destination, customName])
  useDesktopNotifications(s, (project, issue) => {
    selectDesk('coding')
    jump(project, { kind: 'issue', id: issue.id })
  })
  const history = useActivityHistory(all, page === 'activity' && !disconnected, notify)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!coding || e.defaultPrevented || e.isComposing || !s || !p) return
      if (departure.dialog) {
        if (e.key === 'Escape') departure.cancel()
        return
      }
      if (e.key === 'Escape') {
        if (e.target instanceof Element && e.target.closest('.files-docked, .terminal-dock')) return
        if (searching) setSearching(false)
        else if (layer === 'sidebar') setSidebarOverlay(false)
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
      const settings = action === 'workspace' || action === 'settings'
      if (searching || (current && !settings && !['thread', 'brief'].includes(current.kind))) return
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
      const owner =
        type === 'resolve' || type === 'runCheck'
          ? JSON.stringify([project, type, data?.id, data?.task, data?.finalReview])
          : undefined
      if (owner && noticeOwner.current === owner) setToast('')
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
        if (
          type === 'confirmMoveBriefs' ||
          (type === 'confirmMoveBrief' && rejected) ||
          (type === 'launchMission' && !rejected)
        )
          await refreshSnapshot()
        if (type === 'confirmMoveBriefs' && !rejected) {
          notify('Confirmation status unknown. Check the selected tasks before trying again.')
          throw e
        }
        // First assignments and specialist reviews explain errors beside the controls.
        const inline = type === 'startFirstTask' || (type === 'worker' && !!data?.specialistFor)
        if (!inline && !localReads.has(type) && type !== 'retryStorage') notify((e as Error).message, owner)
        throw e
      }
    }
  const act = actionFor(p.id)
  const scope = local ? missions.scope(p) : undefined
  function showPinnedFiles(panel: Frame) {
    const existing = panels.findIndex((item) => item.frameId === panel.frameId)
    if (existing >= 0) {
      if (existing < panels.length - 1) notify('Use Back to return to pinned files.')
      return
    }
    setFeedOverlay(false)
    setSidebarOverlay(false)
    // A visible dock shares keyboard ownership with chat. Focus the exact
    // existing view after any palette or overlay has released its focus trap.
    const pane = files.pane.current
    if (panel === files.active && files.fits && pane && (!current || docked)) {
      const focusFiles = () => {
        if (pane !== files.pane.current || !pane.getClientRects().length) return
        const target = pane.querySelector<HTMLElement>('.files-view[tabindex]') || pane
        target.focus({ preventScroll: true })
      }
      if (layer && layer !== 'dock') requestAnimationFrame(focusFiles)
      else focusFiles()
      return
    }
    // Keep the original key and project. Back returns this view to the dock,
    // even when the chat underneath still leaves too little room to show it.
    const prior = current?.kind === 'tools' ? visiblePanels.slice(0, -1) : visiblePanels
    if (prior.length >= 9) return notify('Use Back before opening pinned files.')
    setPanels([...(prior.at(-1)?.project === panel.project ? prior : []), { ...panel, peekFiles: true }])
  }
  // Settings can be reached from the sidebar, a command or an editor. Keep
  // the caller's frame, including forms with no persisted draft.
  function showSettings(panel: Panel, project: Project) {
    const existing = visiblePanels.find((item) => item.kind === 'settings')
    if (existing) {
      if (existing !== current || existing.project !== project.id)
        return notify('Use Back to return to Settings.')
      // An explicit section request should not remount the settings form.
      if (panel.tab)
        setPanels((stack) =>
          stack.map((item) =>
            item === existing
              ? {
                  ...item,
                  tab: panel.tab,
                  focusStarter: panel.focusStarter,
                  layoutPrompt: panel.layoutPrompt,
                }
              : item,
          ),
        )
      return
    }
    if (visiblePanels.length >= 9) return notify('Use Back before opening Settings.')
    const next = frame(panel, project)
    setPanels((stack) => [...stack, next])
    setFeedOverlay(false)
    setSidebarOverlay(false)
  }
  function visit(panel: Panel, project: Project) {
    if (!current || current.kind === 'choose' || current.project !== project.id) return false
    const message = panel.kind === 'message' && !panel.id
    const tool = isProjectTool(panel.kind) || ['git', 'brief', 'discover'].includes(panel.kind)
    if (!message && panel.kind !== 'tools' && panel.kind !== 'files' && !(launcher && tool)) return false
    if (panel.kind === 'tools' && current.kind === 'tools') return true
    if (current.kind === 'tools' && !launcher) return false
    const prior = launcher ? visiblePanels.slice(0, -1) : visiblePanels
    if (prior.some((item) => item.kind === panel.kind && !item.id && item.project === project.id)) {
      if (launcher) back()
      if (prior.at(-1)?.kind !== panel.kind) notify('Use Back to return to the open panel.')
      return true
    }
    if (prior.length >= 9) {
      notify('Use Back before opening another panel.')
      return true
    }
    if (panel.kind === 'terminal') {
      const parent = prior.at(-1)
      if (
        terminal.prefs.dock &&
        parent &&
        ['thread', 'brief'].includes(parent.kind) &&
        terminal.dock(project, panel.worker)
      ) {
        back()
        return true
      }
      terminal.close()
    }
    const next = frame(panel, project)
    visits.add(next)
    setPanels([...prior, next])
    setSidebarOverlay(false)
    setFeedOverlay(false)
    return true
  }
  const go: Go = (panel, project = p) => {
    if (project.noRepository && ['files', 'git', 'terminal', 'github', 'discover', 'review'].includes(panel.kind))
      return notify('This project has no repository.')
    if (panel.kind === 'settings') return showSettings(panel, project)
    if (project !== contextual && departure.guard(() => go(panel, project))) return
    if (
      panel.kind === 'files' &&
      !panel.worker &&
      !panel.file &&
      !panel.threadTask &&
      !panel.diffLocation &&
      !panel.terminalLocation
    ) {
      const pinned = files.held.find(({ frame }) => frame.project === project.id)
      if (pinned) return showPinnedFiles(pinned.frame)
    }
    if (visit(panel, project) || departure.guard(() => go(panel, project))) return
    if (panel.kind === 'terminal') {
      if (terminal.prefs.dock && terminal.dock(project, panel.worker)) {
        if (project.id !== p.id) choose(project.id)
        if (!docked || current?.project !== project.id) close()
        setFeedOverlay(false)
        setSidebarOverlay(false)
        return
      }
      terminal.close()
    }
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
    setSidebarOverlay(false)
  }
  const open = (panel: Panel) => {
    if (panel.kind === 'settings') return showSettings(panel, contextual)
    if (
      (current?.kind === 'settings' || visiblePanels.some((item) => visits.has(item))) &&
      panels.length >= 9
    )
      return notify('Use Back before opening another panel.')
    if (panel.kind === 'desk') return go(panel, contextual)
    if (panel.kind === 'terminal') {
      if (docked && terminal.prefs.dock && !panel.claudeHandoff && !panel.claudeProfile) return go(panel, contextual)
      terminal.close()
    }
    const next = frame(panel, contextual)
    if (current && visits.has(current)) visits.add(next)
    // Keep linked receipts on the path back to the draft. Sending a new
    // handoff from a task still closes the completed flow as usual.
    if (current?.returnToMove && panel.kind === 'message' && panel.id) next.returnToMove = true
    setPanels((stack) => {
      const top = stack.at(-1)
      const sent =
        current?.kind === 'message' &&
        !current.id &&
        panel.kind === 'message' &&
        panel.id &&
        !panel.returnToRule
      const created = current?.kind === 'worker' && (panel.kind === 'thread' || panel.kind === 'task')
      const delegated =
        current?.kind === 'task' &&
        !current.id &&
        current.source &&
        panel.kind === 'task' &&
        panel.id === current.source
      if (sent || created || delegated) {
        // The submitter may have left or switched projects before the response.
        if (top?.frameId !== current?.frameId) {
          // A shortcut may temporarily cover the sender. Replace only its
          // still-mounted form so returning cannot submit the message twice.
          return sent ? stack.map((item) => (item.frameId === current.frameId ? next : item)) : stack
        }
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
  const nav = (next: Page, project?: Project, keepPanels = false) => {
    if (!keepPanels && departure.guard(() => nav(next, project), project ?? p)) return
    follow.clear()
    if (!keepPanels) close()
    setMapRequest(undefined)
    setDesk(undefined)
    setRequested(undefined)
    setPage(next)
    if (project) choose(project.id)
    else if (!isProjectPage(next) && p.demo && real.length) choose(real[0].id)
    setSidebarOverlay(false)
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
    if (departure.guard(() => openSavedView(view))) return
    nav(view.page)
    setRequested({ ...view })
  }
  function selectedMapKey() {
    // A global page can omit the selected demo from its list. Match the project
    // the Map will actually open before applying any saved card positions.
    const target = projects.find((project) => project.id === selected) ?? p
    return mapVisitKey(target, missions.scope(target))
  }
  function restoreSavedLayout(layout: Layout, keepPanels: boolean, project?: Project) {
    if (!matchesSavedLayout(layout)) {
      notify('Saved layouts changed. Choose a layout again.')
      return false
    }
    return restoreLayout(layout, keepPanels, project)
  }
  function restoreLayout(layout: Layout, keepPanels: boolean, project?: Project) {
    const key = project ? mapVisitKey(project, missions.scope(project)) : selectedMapKey()
    const view = layout.map?.view
    if (view?.group) {
      const target = project ?? projects.find((row) => row.id === selected) ?? p
      if (layout.map?.key !== key || unique(projects, target.id) !== target) {
        notify('Open the original project and mission filter to restore this Map group.')
        return false
      }
    }
    try {
      setPrefs(applyLayout(layout, key))
    } catch {
      notify('Could not restore map positions. Check browser storage and try again.')
      return false
    }
    setSearching(false)
    setFocusMode(layout.focusMode)
    nav(layout.page, project, keepPanels)
    if (view && layout.map?.key === key) setMapRequest({ layout: view, key })
    else if (layout.page === 'map' && captureMapView(key, true).group)
      setMapRequest({ layout: captureMapView(key), key })
    return true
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
    if (width < 1010) {
      if (value) setFeedOverlay(false)
      setSidebarOverlay(value)
    } else setPrefs({ sidebar: value })
  }
  const toggleFeed = () => {
    if (docked && departure.guard(toggleFeed)) return
    setFocusMode(false)
    if (docked) close()
    const value = !showFeed
    if (value && width < 1010) setSidebarOverlay(false)
    if (overlayOnly) setFeedOverlay(value)
    else setPrefs({ feed: value })
  }
  const jump = (project: Project, panel?: Panel) => {
    setSearching(false)
    // A saved location or preset preview is a reversible visit over a draft.
    if (panel?.filePin || panel?.presetPreview) {
      if (panels.length >= 9)
        return notify(
          panel.filePin
            ? 'Use Back before opening another pinned file.'
            : 'Use Back before previewing a preset.',
        )
      if (project === contextual && unique(projects, project.id) === project) open(panel)
      return
    }
    if (!panel) {
      nav(local ? page : 'office', project)
      return
    }
    if (project !== contextual && departure.guard(() => jump(project, panel))) return
    choose(project.id)
    if (!local && (project.demo || ['thread', 'brief'].includes(panel.kind))) setPage('office')
    go(panel, project)
  }
  const run = (
    key: Command,
    target = contextual,
    worker = current?.kind === 'thread' ? current.id : undefined,
  ) => {
    setSearching(false)
    switch (key) {
      case 'savedPrompts':
        setPrompts(true)
        break
      case 'nextAgent': {
        const active =
          current?.kind === 'thread' && current.id ? threadKey(contextual, current.id) : undefined
        const next = nextAgent(projects, p, active)
        if (next) jump(next.project, { kind: 'thread', id: next.worker.id })
        else notify('No other agents need you right now.')
        break
      }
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
        go({ kind: 'settings', tab: 'workspace' }, target)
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
        if (!target.workers.some((w) => !w.archived)) go({ kind: 'worker' }, target)
        else
          go(
            {
              kind: key,
              worker: key === 'task' ? worker : undefined,
              source: key === 'message' ? worker : undefined,
            },
            target,
          )
        break
      case 'agent':
        go({ kind: 'worker' }, target)
        break
      case 'files':
        if (files.active?.project === target.id) showPinnedFiles(files.active)
        else go({ kind: key, worker }, target)
        break
      case 'missions':
      case 'git':
      case 'terminal':
      case 'teams':
      case 'preview':
      case 'tools':
      case 'github':
        go({ kind: key, worker }, target)
        break
      case 'connect':
        setSearching('connect')
        break
      case 'palette':
        setSearching(true)
        break
      default:
        go({ kind: key }, target)
    }
  }
  const launchShortcut: LaunchShortcut = (project, action) => {
    if (unique(projects, project.id) !== project) return
    const tools = current?.kind === 'tools'
    if (project !== contextual && departure.guard(() => launchShortcut(project, action))) return
    if (typeof action !== 'string') {
      const keep = launcher && project === contextual
      if (restoreSavedLayout(action, !!current && (!tools || !!keep), tools ? project : undefined) && keep)
        back()
      return
    }
    if (!tools) return run(action)
    // The selector in Project tools may point to a different checkout.
    const worker = project === contextual ? current.worker : undefined
    const agent = unique(project.workers, worker)
    if (worker && (!agent || agent.archived)) return notify('Reopen Project tools to use an active checkout.')
    if (['settings', 'workspace', 'theme', 'sidebar', 'focus', 'feed'].includes(action)) back()
    if (project !== p) choose(project.id)
    run(action, project, worker)
  }
  const back = () => setPanels((x) => x.slice(0, -1))
  function floatFiles(panel: Frame) {
    files.release(panel)
    setPanels((stack) =>
      panel.peekFiles
        ? stack.map((item) => (item.frameId === panel.frameId ? { ...item, peekFiles: undefined } : item))
        : [...stack.slice(-8), panel],
    )
  }
  const topProject = contextual
  const panelNotice = layer === 'panel' && (current?.kind === 'task' || current?.kind === 'issue')
  const notice = toast && (
    <button
      className="toast"
      role="alert"
      tabIndex={layer && layer !== 'dock' ? -1 : 0}
      onMouseDown={panelNotice ? (event) => event.preventDefault() : undefined}
      onClick={() => setToast('')}
    >
      <TriangleAlert size={17} />
      {toast}
      <X size={14} />
    </button>
  )
  const modal = (panel: Frame, index: number) => {
    const pinned = index < 0
    // The project menu can open another project's settings over a docked chat.
    // A hidden frame must keep its own project and its own action destination.
    const contextual = pinned
      ? unique(projects, panel.project)!
      : projects.find((p) => p.id === panel.project)!
    const showing = pinned ? files.active === panel && files.fits : index + 1 === panels.length
    if (panel.kind === 'issue' && panel.id) {
      const target = derivedIssuePanel(panel.id)
      if (target) panel = { ...panel, ...target }
    }
    const drawer = ['thread', 'brief'].includes(panel.kind)
    const depth = index + 1
    const visiting = index > 0 && visits.has(panel)
    // Closing a receipt (or its linked question) must preserve the underlying draft.
    const inspecting =
      index > 0 && (panel.kind === 'incoming' || panels[index - 1].kind === 'incoming' || panel.returnToMove)
    const dismiss = pinned
      ? () => files.release(panel)
      : panel.peekFiles ||
          panel.filePin ||
          visiting ||
          (index > 0 && panel.kind === 'files') ||
          inspecting ||
          (index > 0 &&
            (panel.ruleSuggestion ||
              panel.taskRule ||
              panel.pairPlan ||
              panel.returnToRule ||
              panel.messageDraft ||
              panel.presetPreview ||
              (panel.kind === 'message' && panels[index - 1]?.kind === 'thread') ||
              panel.rolePreset ||
              panel.kind === 'settings' ||
              panels[index - 1]?.kind === 'settings' ||
              panel.kind === 'splitChats' ||
              panels[index - 1]?.kind === 'splitChats'))
        ? back
        : close
    const closeTool = panel.peekFiles
      ? () => {
          files.release(panel)
          back()
        }
      : pinned
        ? dismiss
        : index
          ? back
          : close
    // Map navigation closes all panels. Never offer it over a hidden draft.
    const foreground =
      showing && (pinned ? !layer || layer === 'dock' : layer === 'panel' || layer === 'dock')
    const pinnable =
      panel.kind === 'files' &&
      !panel.filePin &&
      !panel.threadTask &&
      !panel.diffLocation &&
      !panel.replyPath &&
      !panel.terminalLocation &&
      (index === 0 || (index === 1 && ['thread', 'brief'].includes(panels[0].kind))) &&
      files.fits &&
      unique(projects, panel.project) === contextual &&
      !files.held.some((held) => held.frame.project === panel.project)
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
    const traceId =
      foreground &&
      !index &&
      panel.kind === 'task' &&
      panel.id &&
      unique(projects, contextual.id) === contextual
        ? panel.id
        : undefined
    const taskScope = traceId ? missions.scope(contextual) : undefined
    const outside = !!taskScope && !!traceId && !taskScope.tasks.has(traceId)
    const trace = traceId && taskTrace(contextual, traceId, outside ? undefined : taskScope)
    const fromConnect =
      index === 1 &&
      page === 'map' &&
      panel.pairPlan &&
      panel.fromBlankComposer &&
      panels[0].kind === 'message' &&
      !panels[0].id
    const filteredRun =
      scope && contextual === p && panel.kind === 'task' && !panel.id
        ? missionChoices((p as MissionProject).missions).find((row) => row.mission === scope.mission)
        : undefined
    const detail = {
      chatView:
        panel.kind === 'thread'
          ? {
              main: mainChat,
              sidebar: mainChat && (!sidebar || focusMode) ? toggleSidebar : undefined,
              toggle: () => {
                if (!showing) return
                if (mainChat) {
                  const returnToWorkspace = () => {
                    close()
                    setPrefs({ mainChat: false })
                  }
                  if (!departure.guard(returnToWorkspace)) returnToWorkspace()
                  return
                }
                setPrefs({ mainChat: true })
              },
              navigate: (id: string) => {
                const target = unique(contextual.workers, id)
                if (showing && target && !target.archived) jump(contextual, { kind: 'thread', id })
              },
            }
          : undefined,
      filesDocked: pinned,
      returnToFilesDock: panel.peekFiles ? back : undefined,
      dockFiles:
        pinned || panel.peekFiles
          ? () => floatFiles(panel)
          : pinnable
            ? () => {
                files.hold(panel, contextual)
                if (p.id !== contextual.id) choose(contextual.id)
                back()
              }
            : undefined,
      // A late success should retire its own form without closing a newer one.
      retire: () => setPanels((stack) => stack.filter((entry) => entry.frameId !== panel.frameId)),
      foreground,
      activeMission:
        filteredRun && scope ? { name: filteredRun.name, participants: scope.participants } : undefined,
      peerAnswered: follow.forProject(contextual),
      taskMapLink: trace
        ? {
            key: trace.key,
            follow: trace.follow,
            clearMission: outside,
            open: () => {
              if (outside) missions.choose(contextual, '')
              nav('map', contextual)
              setMapRequest({ showTask: trace })
            },
          }
        : undefined,
      mapLink: message?.from
        ? {
            clearMission,
            open: (view?: 'sequence') => {
              const { id, from, to, at, kind } = message
              if (!from) return
              if (clearMission) missions.choose(contextual, '')
              nav('map', contextual)
              setMapRequest({
                project: contextual.id,
                demo: !!contextual.demo,
                frame: panel.frameId,
                sequence: view === 'sequence',
                id,
                from,
                to,
                at,
                kind,
              })
            },
          }
        : undefined,
      missionMapLink:
        foreground &&
        panel.kind === 'missions' &&
        (!index || fromConnect) &&
        unique(projects, contextual.id) === contextual
          ? (mission: Mission) => {
              const key = missionMapTarget(contextual, mission)
              if (!key) return
              return {
                key,
                open: () => {
                  missions.choose(contextual, mission.id)
                  nav('map', contextual)
                  setMapRequest({ showMission: key })
                },
              }
            }
          : undefined,
      openTeamMap:
        panel.kind === 'teams' && !contextual.demo && unique(projects, contextual.id) === contextual
          ? () => {
              missions.choose(contextual, '')
              nav('map', contextual)
              setMapRequest({ showTeam: contextual.id })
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
      open: pinned
        ? (next: Panel) => {
            if (foreground && topProject.id === panel.project) open(next)
          }
        : open,
      close,
    }
    const dock = drawer && docked && depth === panels.length
    return (
      <div
        key={panel.frameId}
        className={
          pinned
            ? 'files-docked'
            : 'shade ' + (drawer ? 'drawer ' : '') + (dock ? 'docked ' : '') + 'panel-' + panel.kind
        }
        data-main-chat={(mainChat && dock) || undefined}
        data-side={pinned ? fileDock.side : dock && !mainChat ? prefs.chatSide : undefined}
        style={{
          display: showing ? 'flex' : 'none',
          width: pinned ? Math.min(files.max, fileDock.width) : undefined,
        }}
        onMouseDown={(e) => {
          if (!pinned && e.target === e.currentTarget) {
            // Do not let the backdrop blur the field restored on dismissal.
            if (panel.kind === 'settings' || dismiss === back) e.preventDefault()
            dismiss()
          }
        }}
      >
        <div
          className="modal"
          ref={pinned && showing ? files.pane : undefined}
          role={pinned ? 'region' : 'dialog'}
          aria-label={panelLabel(panel, contextual)}
          aria-modal={pinned ? undefined : !dock}
          aria-description={
            panel.kind === 'terminal'
              ? 'Press Shift+Escape to move from terminal input to Close terminal.'
              : undefined
          }
          tabIndex={-1}
          data-active-layer={!pinned && showing ? (dock ? 'dock' : 'panel') : undefined}
        >
          {showing && !dock && panel.kind === 'thread' && <DesignReview banner />}
          {pinned && showing && <FilesDivider dock={fileDock} max={files.max} />}
          {dock && !mainChat && <ResizeHandle key={prefs.chatSide} ui={ui} side="chat" />}
          {index > 0 && (
            <button className="back" onClick={back}>
              <ArrowLeft size={14} />
              Back
            </button>
          )}
          <PanelBoundary close={closeTool}>
            {!pinned && !drawer && <ToolDock kind={panel.kind} />}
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
                      go({ kind: project.workers.some((w) => !w.archived) ? panel.tab! : 'worker' }, project)
                    }}
                  >
                    <Folder size={16} />
                    {project.name}
                    <small>{project.cwd}</small>
                  </button>
                ))}
              </div>
            ) : panel.kind === 'repo' ? (
              <Repo blank={panel.tab === 'blank'} projects={projects} openProject={openProject} act={act} close={close} />
            ) : panel.kind === 'settings' ? (
              <PreferencesPanel
                {...detail}
                ui={ui}
                s={s}
                workspace={{
                  page,
                  focusMode,
                  sidebar: prefs.sidebar !== false,
                  feed: desktopFeed,
                  mapKey: selectedMapKey(),
                  focusStarter: panel.focusStarter,
                  restore: (layout, keepSettings) => {
                    const restored = restoreLayout(layout, true)
                    if (restored && !keepSettings) back()
                    return restored
                  },
                }}
                initial={panel.tab}
                openProjectThread={(projectId, workerId, keepSettings) => {
                  const target = unique(projects, projectId)
                  if (!target || target.demo || !unique(target.workers, workerId)) return
                  const thread = { kind: 'thread', id: workerId } as const
                  if (!index && !keepSettings) return go(thread, target)
                  if (panels.length >= 9) return notify('Use Back before opening another panel.')
                  const next = frame(thread, target)
                  setPanels((stack) => [...stack, next])
                }}
                originalName={s.projects.find((x) => x.id === contextual.id)!.name}
                close={() => {
                  // A delayed save cannot dismiss a newer panel.
                  setPanels((stack) => (stack.at(-1)?.frameId === panel.frameId ? stack.slice(0, -1) : stack))
                }}
              />
            ) : panel.kind === 'tools' ? (
              <ProjectTools
                p={contextual}
                launch={launchShortcut}
                projects={projects.filter((x) => !x.demo || contextual.demo || prefs.showDemo)}
                worker={panel.worker}
                ui={ui}
                jump={jump}
                close={closeTool}
              />
            ) : panel.kind === 'terminal' && !contextual.demo ? (
              <TerminalPanel
                {...detail}
                close={index ? back : close}
                onDock={
                  terminal.fits && (!index || ['thread', 'brief'].includes(panels[index - 1].kind))
                    ? (worker) => {
                        if (!terminal.dock(contextual, worker)) return
                        terminal.prefs.change({ dock: true })
                        if (p.id !== contextual.id) choose(contextual.id)
                        if (index) back()
                        else close()
                      }
                    : undefined
                }
              />
            ) : isProjectTool(panel.kind) ? (
              <ToolPanel
                {...detail}
                actFor={actionFor}
                snapshot={{ ...s, projects }}
                jump={jump}
                close={closeTool}
              />
            ) : panel.kind === 'git' ? (
              <Git {...detail} close={visiting ? back : close} />
            ) : panel.kind === 'splitChats' ? (
              <SplitChats {...detail} close={dismiss} />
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
              <Details
                {...detail}
                close={panel.onWorkerCreated ? back : dismiss}
                onVisit={detail.foreground ? threads.visit : undefined}
              />
            )}
          </PanelBoundary>
        </div>
        {panelNotice && !pinned && showing && notice}
      </div>
    )
  }
  const runtime = codexStatus(s)
  const loginNotice = s.loginReviewError
    ? 'Relay couldn’t save a sign-in hold. Check local storage before restarting.'
    : s.defaultHomeChanged || s.accounts?.some((account) => account.defaultHomeChanged)
      ? 'The Default Codex home changed. Work on that profile is on hold.'
      : s.loginReview || s.accounts?.some((account) => account.loginReview)
        ? 'Work is on hold for a Codex account until you confirm its sign-in.'
        : undefined
  const assignment = local && (
    <FirstAssignment
      key={p.id}
      p={p}
      prefs={prefs}
      state={first}
      customize={(text) => showSettings({ kind: 'settings', tab: 'workspace', layoutPrompt: { text } }, p)}
      act={act}
      queue={codexStatus(s, {}).queue}
      account={s.accounts?.find((a) => a.id === 'default')?.name}
      add={() => go({ kind: 'worker' })}
      accounts={turnAccounts(s)}
      assign={unique(projects, p.id) === p ? go : undefined}
      teams={(preset?: string) =>
        go(preset ? { kind: 'teams', id: preset, tab: 'preview' } : { kind: 'teams' })
      }
      discover={() => go({ kind: 'discover' })}
    />
  )
  const starter = !scope && first.eligible && assignment
  const workspace = (
    <div className="app" data-chat-layout={mainChat || undefined} {...focus}>
      {prompts && <SavedPrompts close={() => setPrompts(false)} />}
      {sidebar && !focusMode && (
        <>
          <div className="nav-shade" onClick={() => setSidebarOverlay(false)} />
          <aside
            className="sidebar"
            aria-label="Workspace navigation"
            role={mobileSidebar ? 'dialog' : undefined}
            aria-modal={mobileSidebar || undefined}
            tabIndex={mobileSidebar ? -1 : undefined}
            data-active-layer={mobileSidebar ? 'sidebar' : undefined}
          >
            <div className="brand">
              <Switcher select={selectDesk} customSpaces={s.customSpaces} refreshSnapshot={refreshSnapshot} />
              <button className="icon-btn" onClick={toggleSidebar} title="Hide sidebar">
                <PanelLeft size={17} />
              </button>
            </div>
            {!real.length && (
              <button className="btn" onClick={() => selectDesk('today')}>
                <Blocks size={16} />
                Personal workspaces
              </button>
            )}
            <button className="open-search" onClick={() => setSearching(true)}>
              <Search size={16} />
              Quick search{shortcut(prefs, 'palette') && <kbd>{displayKey(shortcut(prefs, 'palette'))}</kbd>}
            </button>
            <DesignSlot location="sidebar" />
            <WorkspaceNav
              page={page}
              project={p}
              nav={nav}
              go={go}
              hidden={prefs.hiddenNav}
              inboxScope={inboxScope}
              repositoryInbox={!!repoInbox}
              decisions={openIssues.length}
              reviews={due.length}
              activityPanel={local && mobileSidebar && width <= 355 ? toggleFeed : undefined}
            />
            <div className="projects-title">
              <div className="thread-switch" role="group" aria-label="Sidebar view">
                <button
                  aria-pressed={!prefs.threadSidebar}
                  onClick={() => setPrefs({ threadSidebar: false })}
                >
                  Projects
                </button>
                <button aria-pressed={prefs.threadSidebar} onClick={() => setPrefs({ threadSidebar: true })}>
                  Threads
                </button>
              </div>
            </div>
            {prefs.threadSidebar ? (
              <SidebarThreads
                key={p.demo ? p.id : 'repositories'}
                projects={projects}
                current={p}
                accounts={turnAccounts(s)}
                ui={ui}
                jump={jump}
                active={
                  current?.kind === 'thread' && current.id ? threadKey(contextual, current.id) : undefined
                }
              />
            ) : (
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
            )}
            <ResizeHandle ui={ui} side="sidebar" />
            <div className="side-bottom">
              <button onClick={() => setPrompts(true)}>
                <SquareSlash size={17} />
                Saved prompts
              </button>
              <button onClick={() => go({ kind: 'repo', tab: 'blank' })}>
                <Plus size={17} /> New project
              </button>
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
      <main ref={files.main} onKeyDownCapture={terminal.onKeyDownCapture}>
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
              {!p.noRepository && (
                <span className="branch">
                  <GitBranch size={14} />
                  {p.branch}
                </span>
              )}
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
          <LayoutSwitcher
            mapKey={selectedMapKey}
            restore={(layout) => launchShortcut(p, layout)}
            manage={() => go({ kind: 'settings', tab: 'layouts' })}
            notify={notify}
          />
          {files.active && !files.fits ? (
            <button
              className="icon-btn"
              title="Open pinned files"
              aria-label="Open pinned files"
              onClick={() => showPinnedFiles(files.active!)}
            >
              <Files size={16} />
            </button>
          ) : (
            local && <PinnedTool p={p} prefs={prefs} open={go} />
          )}
          {focusMode && (
            <button className="icon-btn" title="Leave focus mode" onClick={() => setFocusMode(false)}>
              <Minimize2 size={16} />
            </button>
          )}
          <div className="workspace-actions">
            {local && (
              <div className="workspace-view">
                <button
                  className="brief-btn open-main-chat"
                  title="Chat view"
                  aria-label="Chat view"
                  onClick={() => {
                    const workers = uniqueById(p.workers).filter((w) => !w.archived)
                    const recent = threads.recent.find((row) => row.project.id === p.id)?.worker
                    const target = recent ?? workers.find((w) => w.run) ?? workers[0]
                    setPrefs({ mainChat: true })
                    if (target) jump(p, { kind: 'thread', id: target.id })
                    else go({ kind: 'worker' })
                  }}
                >
                  <MessageSquare size={16} />
                  <span>Chat</span>
                </button>
                <div className="seg view" role="group" aria-label="Project view">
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
        {!showFrontend && <DesignSlot location="workspace" />}
        {local &&
          !focusMode &&
          !!prefs.projectViews[p.id]?.shortcuts?.length &&
          unique(projects, p.id) === p && (
            <WorkspaceShortcuts key={p.id} project={p} ui={ui} launch={launchShortcut} />
          )}
        {local && !sidebar && !focusMode && (
          <PinnedChats
            p={p}
            projects={projects}
            prefs={prefs}
            active={current?.kind === 'thread' && current.project === p.id ? current.id : undefined}
            go={go}
          />
        )}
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
            <OrbitGuide
              p={p}
              available={!disconnected && !scope && unique(projects, p.id) === p}
              open={open}
              repository={() => go({ kind: 'repo' })}
              trace={(request) => {
                nav('map', p, !!current)
                setMapRequest(request)
              }}
            />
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
        {showFrontend && (
          <FrontendSurface edit={() => run('workspace')} installed={() => page !== 'office' && nav('office')} />
        )}
        <Activity mode={showFrontend ? 'hidden' : 'visible'}>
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
              <PanelBoundary close={() => nav('office', undefined, true)}>
                <TeamMap
                  act={act}
                  onLayouts={() => open({ kind: 'settings', tab: 'layouts' })}
                  projectConflict={unique(projects, p.id) !== p}
                  request={mapRequest}
                  onRequestHandled={(found) => {
                    setMapRequest(undefined)
                    if (!found)
                      notify(
                        mapRequest && 'showMission' in mapRequest
                          ? 'This mission is no longer available on the Map.'
                          : mapRequest && 'showTask' in mapRequest
                            ? 'This task is no longer available on the Map.'
                            : 'This connection is no longer available on the Map.',
                      )
                  }}
                  accounts={turnAccounts(s)}
                  key={mapVisitKey(p, scope)}
                  p={p}
                  open={go}
                  scope={scope}
                  starter={starter}
                  motion={prefs.motion}
                />
              </PanelBoundary>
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
        </Activity>
        {terminal.view && terminal.fits && (
          <PanelBoundary key={terminal.view.id} close={terminal.close}>
            <TerminalPanel
              p={p}
              panel={{ kind: 'terminal', worker: terminal.view.worker }}
              act={act}
              snapshot={{ ...s, projects }}
              foreground={!layer || layer === 'dock'}
              open={open}
              close={terminal.close}
              onCheckout={terminal.checkout}
              onUndock={(worker) => {
                terminal.prefs.change({ dock: false })
                terminal.close()
                const dialog = frame({ kind: 'terminal', worker }, p)
                setPanels((stack) => [...stack.slice(-8), dialog])
              }}
            />
          </PanelBoundary>
        )}
      </main>
      {[...filePanes.map((item) => item.frame), ...visiblePanels].map((panel, i) =>
        modal(panel, i - filePanes.length),
      )}
      {searching && (
        <QuickOpen
          key={searching === 'connect' ? 'connect' : 'search'}
          connect={searching === 'connect' ? { ...s, projects } : undefined}
          accounts={turnAccounts(s)}
          recent={threads.recent}
          previous={threads.previous}
          openSavedView={openSavedView}
          restoreLayout={(layout) => restoreSavedLayout(layout, !!current)}
          previewStarter={(name) => {
            setSearching(false)
            showSettings({ kind: 'settings', tab: 'workspace', focusStarter: { name } }, contextual)
          }}
          projects={projects.filter((x) => !x.demo || p.demo || prefs.showDemo)}
          active={contextual}
          prefs={prefs}
          run={run}
          jump={jump}
          close={() => setSearching(false)}
        />
      )}
      {departure.dialog}
      {!panelNotice && notice}
    </div>
  )
  return (
    <>
      {mode.enabled && (
        <PanelBoundary key={destination} close={mode.toggle}>
          <CodingPaneContext.Provider
            value={{
              projects: real,
              current: p?.id,
              disconnected,
              open: function openProject(id) {
                const project = real.find((item) => item.id === id)
                if (!project || disconnected) return
                if (departure.guard(() => openProject(id), project)) return
                mode.remember('coding', false)
                selectDesk('coding')
                nav('office', project)
              },
            }}
          >
            <PaneShell
              space={destination}
              customSpaces={s.customSpaces}
              refreshSnapshot={refreshSnapshot}
              switchSpace={(space) => {
                mode.remember(space, true)
                selectDesk(space)
              }}
              accounts={s.accounts}
              exit={mode.toggle}
              navigate={(next) => {
                if (next === destination) mode.toggle()
                else selectDesk(next)
              }}
            />
          </CodingPaneContext.Provider>
        </PanelBoundary>
      )}
      <OpenPanes.Provider value={mode.enabled ? undefined : mode.toggle}>
        <WorkspaceSlot enabled={mode.enabled} onWidth={setWidth}>
          <Activity mode={coding ? 'visible' : 'hidden'}>
            <DesignContext.Provider
              value={{ ...design, project: p, run, accounts: s.accounts, refreshSnapshot }}
            >
              <DesignStyle />
              {(!layer || layer === 'dock') && !prompts && <DesignReview banner />}
              <SpriteRoster snapshot={s} disconnected={disconnected}>
                {workspace}
              </SpriteRoster>
            </DesignContext.Provider>
          </Activity>
          {visitedDesks && (
            <PanelBoundary
              close={() => {
                selectDesk('coding')
                markVisited(false)
              }}
            >
              <DeskHome
                active={destination}
                select={selectDesk}
                projects={real}
                revision={s.deskRevision}
                connection={{
                  online: s.online && !disconnected,
                  signedIn: s.signedIn,
                  accountChanged: s.accountChanged,
                  error: s.error,
                  disconnected,
                  reconnect: () => act('reconnect'),
                }}
                accounts={s.accounts}
                refreshSnapshot={refreshSnapshot}
                customSpaces={s.customSpaces}
                disconnected={disconnected}
                openConnection={() => {
                  selectDesk('coding')
                  open({ kind: 'settings', tab: 'account' })
                }}
                decision={(project, id) => {
                  selectDesk('coding')
                  jump(project, { kind: 'issue', id })
                }}
              />
            </PanelBoundary>
          )}
        </WorkspaceSlot>
      </OpenPanes.Provider>
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <>
    <PasteLimit />
    {location.hash.startsWith('#pane/') ? <Popout /> : <App />}
  </>,
)
