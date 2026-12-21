import { validNavigation, interfaceFonts, corners } from './workspaceAppearance'
import { useLayoutEffect, useRef, useState } from 'react'
import { useLocalText } from './localDrafts'
import { changes, mergePreferences, normalizePinOrder } from './preferenceChanges'
import { validAccent } from './customAccent'
import {
  colors,
  layoutColors,
  paletteChoice,
  workspaceTones,
  type WorkspaceColors,
  type Hue,
} from './workspaceColors'
import type { Project, Worker } from './types'
import type { Page } from './Work'

export { colors, type Hue } from './workspaceColors'
export const bindings = {
  palette: ['Search and run commands', 'mod+k'],
  task: ['New task', 'mod+shift+k'],
  agent: ['Add agent', 'mod+shift+a'],
  inbox: ['Go to inbox', 'mod+shift+i'],
  next: ['Next open decision', 'mod+shift+j'],
  git: ['Review Git changes', 'mod+shift+d'],
  tools: ['Project tools', 'mod+shift+p'],
  missions: ['Missions', 'mod+shift+m'],
  teams: ['Team templates', ''],
  discover: ['Find Codex threads', ''],
  attention: ['Attention center', ''],
  usage: ['Usage and turn limits', ''],
  files: ['Browse files', 'mod+shift+e'],
  terminal: ['Terminal', 'mod+`'],
  github: ['GitHub issues and pull requests', ''],
  preview: ['Preview local app', ''],
  list: ['Switch to List or Office', 'mod+shift+l'],
  map: ['Go to project map', ''],
  brief: ['Project brief', 'mod+shift+b'],
  sidebar: ['Toggle sidebar', 'mod+b'],
  feed: ['Toggle activity', 'mod+shift+y'],
  settings: ['Open settings', 'mod+,'],
  message: ['New message', ''],
  repo: ['Open repository', ''],
  focus: ['Focus mode', ''],
  theme: ['Switch color theme', ''],
  workspace: ['Workspace preferences', ''],
  overview: ['Go to overview', ''],
  tasks: ['Go to tasks', ''],
  messages: ['Go to messages', ''],
  activity: ['Go to activity', ''],
  connect: ['Connect agents', ''],
  lastThread: ['Last other thread', 'mod+shift+1'],
  nextAgent: ['Next agent needing you', 'mod+shift+8'],
  savedPrompts: ['Saved prompts', ''],
} as const
export type Command = keyof typeof bindings
export const commands = Object.keys(bindings) as Command[]
export type ProjectView = {
  tool?: Command
  shortcuts?: string[]
  label?: string
  group?: string
  color?: Hue
  pin?: boolean
  pins?: string[]
  pinOrder?: string[]
  collapsed?: boolean
  order?: string[]
  hiddenLayers?: string[]
  zoom?: number
}
export type ViewFilters = {
  runs?: import('./missions/runSelection').RunRef[]
  selection: string
  query: string
  filter: string
  agent: string
  agentProject?: string
}
export type SavedView = ViewFilters & { id: string; name: string; page: Page }
// Empty values leave each reader's original desktop and mobile sizes intact.
export const readingSizes = {
  small: { label: 'Small', chat: '12px', code: '11px' },
  default: { label: 'Default', chat: '', code: '' },
  large: { label: 'Large', chat: '15px', code: '14px' },
  larger: { label: 'Larger', chat: '17px', code: '16px' },
}
type ReadingSize = keyof typeof readingSizes
export const validReadingSize = (size: unknown): size is ReadingSize =>
  typeof size === 'string' && Object.hasOwn(readingSizes, size)

export type Prefs = WorkspaceColors & {
  foldedGroups?: string[]
  savedViews: SavedView[]
  theme: 'dark' | 'light' | 'system'
  start: Page | 'last'
  uiMode: 'simple' | 'full'
  density: 'comfortable' | 'compact'
  chatTextSize: ReadingSize
  codeTextSize: ReadingSize
  sort: 'manual' | 'recent' | 'name' | 'status'
  motion: boolean
  room: 'auto' | 'day' | 'night' | 'plain'
  labels: 'task' | 'role' | 'both'
  send: 'enter' | 'mod'
  dock: boolean
  chatSide: 'left' | 'right'
  showDemo: boolean
  composerPosition: 'bottom' | 'center' | 'top'
  composerTools: boolean
  hiddenNav: string[]
  mainChat: boolean
  threadSidebar: boolean
  threadOrder: 'recent' | 'oldest' | 'attention'
  threadDetail: 'status' | 'task' | 'account' | 'checkout'
  reopenChat: boolean
  interfaceFont: (typeof interfaceFonts)[number]
  corners: (typeof corners)[number]
  sidebarSide: 'left' | 'right'
  sidebar?: boolean
  feed?: boolean
  sidebarWidth?: number
  chatWidth?: number
  projectViews: Record<string, ProjectView>
  keys: Partial<Record<Command, string>>
}
export const defaults: Prefs = {
  theme: 'light',
  color: 'Violet',
  palette: 'Classic',
  accentOverride: undefined,
  customAccent: undefined,
  start: 'last',
  uiMode: 'full',
  density: 'comfortable',
  chatTextSize: 'default',
  codeTextSize: 'default',
  sort: 'manual',
  motion: true,
  room: 'auto',
  labels: 'task',
  savedViews: [],
  dock: true,
  chatSide: 'right',
  send: 'enter',
  showDemo: true,
  interfaceFont: 'default',
  corners: 'default',
  sidebarSide: 'left',
  composerPosition: 'bottom',
  composerTools: false,
  hiddenNav: [],
  mainChat: false,
  threadSidebar: false,
  threadOrder: 'recent',
  threadDetail: 'status',
  reopenChat: false,
  projectViews: {},
  keys: {},
}
export type Update = (change: Partial<Prefs>) => void
export const isMac = /Mac|iPhone|iPad/.test(navigator.platform)
export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function shortcut(prefs: Prefs, id: Command) {
  // Users could already have assigned this new default to another command.
  if (
    (id === 'lastThread' || id === 'nextAgent') &&
    prefs.keys[id] === undefined &&
    commands.some((other) => prefs.keys[other] === bindings[id][1])
  )
    return ''
  return prefs.keys[id] ?? bindings[id][1]
}
export function displayKey(value: string) {
  if (!value || typeof value !== 'string') return ''
  return value
    .split('+')
    .map((v) =>
      v === 'mod'
        ? isMac
          ? '⌘'
          : 'Ctrl'
        : v === 'shift'
          ? isMac
            ? '⇧'
            : 'Shift'
          : v === 'alt'
            ? isMac
              ? '⌥'
              : 'Alt'
            : v.toUpperCase(),
    )
    .join(isMac ? '' : ' + ')
}
export function chord(e: KeyboardEvent) {
  if (e.isComposing || e.repeat || !(e.metaKey || e.ctrlKey) || e.key.length !== 1 || e.key === ' ') return ''
  const key = e.code.startsWith('Key')
    ? e.code.slice(3)
    : e.code.startsWith('Digit')
      ? e.code.slice(5)
      : e.key
  return ['mod', e.altKey ? 'alt' : '', e.shiftKey ? 'shift' : '', key.toLowerCase()]
    .filter(Boolean)
    .join('+')
}

const settingsKey = 'relay:prefs'
function readSettings() {
  try {
    const stored = JSON.parse(localStorage.getItem(settingsKey) ?? '{}')
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return
    const mirror = localStorage.getItem('relay:send') === 'mod' ? 'mod' : 'enter'
    const prefs: Prefs = { ...defaults, send: mirror, ...stored }
    Object.assign(prefs, layoutColors(prefs))
    if (!validAccent(prefs.customAccent)) delete prefs.customAccent
    if (!['bottom', 'center', 'top'].includes(prefs.composerPosition)) prefs.composerPosition = 'bottom'
    prefs.composerTools = prefs.composerTools === true
    if (!validNavigation(prefs.hiddenNav)) prefs.hiddenNav = []
    if (!interfaceFonts.includes(prefs.interfaceFont)) prefs.interfaceFont = 'default'
    if (!corners.includes(prefs.corners)) prefs.corners = 'default'
    if (prefs.sidebarSide !== 'right') prefs.sidebarSide = 'left'
    prefs.mainChat = prefs.mainChat === true
    prefs.threadSidebar = prefs.threadSidebar === true
    prefs.reopenChat = prefs.reopenChat === true
    if (!['recent', 'oldest', 'attention'].includes(prefs.threadOrder)) prefs.threadOrder = 'recent'
    if (!['status', 'task', 'account', 'checkout'].includes(prefs.threadDetail)) prefs.threadDetail = 'status'
    if (prefs.uiMode !== 'simple') prefs.uiMode = defaults.uiMode
    if (!validReadingSize(prefs.chatTextSize)) prefs.chatTextSize = 'default'
    if (!validReadingSize(prefs.codeTextSize)) prefs.codeTextSize = 'default'
    if (prefs.chatSide !== 'left') prefs.chatSide = 'right'
    if (
      !prefs.keys ||
      !prefs.projectViews ||
      typeof prefs.projectViews !== 'object' ||
      Array.isArray(prefs.projectViews) ||
      !Array.isArray(prefs.savedViews) ||
      !Object.hasOwn(colors, prefs.color)
    )
      return
    // The sidebar, pin strip and Quick search share these lists. Ignore a
    // damaged list without losing valid pins or metadata in other projects.
    for (const view of Object.values(prefs.projectViews)) {
      if (!view || typeof view !== 'object' || Array.isArray(view)) return
      for (const key of ['pins', 'order', 'shortcuts'] as const) {
        const list = view[key]
        if (list === undefined) continue
        if (!Array.isArray(list)) delete view[key]
        else view[key] = list.filter((id) => typeof id === 'string' && !!id.trim())
      }
      normalizePinOrder(view)
    }
    return { prefs, mirror }
  } catch {
    // Never replace inaccessible settings with this tab's defaults.
    return undefined
  }
}

export function useSettings() {
  const [prefs, set] = useState<Prefs>(() => readSettings()?.prefs ?? defaults)
  const [unsaved, setUnsaved] = useState(false)
  const memory = useRef({ saved: prefs, local: prefs })
  const send = useLocalText('relay:send')

  // Storage events can arrive after another local action, or out of date.
  // Read through on each action, including two updates in the same handler.
  function sync(patch?: Partial<Prefs>, direct = false) {
    const stored = readSettings()
    const { saved, local } = memory.current
    const base = stored?.prefs ?? saved
    const latest = saved === local ? base : mergePreferences(base, saved, changes(saved, local))
    // A preset click changes the surface. Resolve its accent against the
    // latest selection in case another tab just picked an override.
    if (patch?.palette && !('color' in patch)) patch = { ...patch, ...paletteChoice(latest, patch.palette) }
    const next = patch ? mergePreferences(latest, prefs, patch, direct) : latest
    let persisted = !!stored && !patch && saved === local
    if (patch && stored) {
      try {
        localStorage.setItem(settingsKey, JSON.stringify(next))
        persisted = true
      } catch {
        // Retain unsaved edits in this tab and rebase them on the next edit.
      }
    }
    memory.current = { saved: persisted ? next : base, local: next }
    setUnsaved(!persisted)
    set(next)
    // Keep mounted chat composers in sync through their existing subscription.
    if (patch?.send !== undefined || (patch && send.temporary) || (persisted && next.send !== stored?.mirror))
      send.setText(next.send)
  }

  useLayoutEffect(() => {
    function receive(event: StorageEvent) {
      if (event.key === settingsKey || event.key === null) sync()
    }
    window.addEventListener('storage', receive)
    sync()
    return () => window.removeEventListener('storage', receive)
  }, [])

  // A failed mirror write can leave a tab-local value after a remote reset.
  useLayoutEffect(() => {
    if (send.temporary && send.text !== prefs.send) send.setText(prefs.send)
  }, [send.temporary, send.text, prefs.send])

  const [dark, setDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches)
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)')
    function changed() {
      setDark(media.matches)
    }
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [])
  const theme = prefs.theme === 'system' ? (dark ? 'dark' : 'light') : prefs.theme
  useLayoutEffect(() => {
    const root = document.documentElement
    root.dataset.theme = theme
    root.dataset.interfaceFont = prefs.interfaceFont
    root.dataset.corners = prefs.corners
    root.dataset.sidebar = prefs.sidebarSide
    root.dataset.uiMode = prefs.uiMode
    root.dataset.density = prefs.density
    root.dataset.motion = prefs.motion ? 'on' : 'off'
    root.dataset.palette = prefs.palette ?? 'Classic'
    const { accent, primary } = workspaceTones(prefs, theme === 'dark')
    root.style.setProperty('--accent', accent)
    root.style.setProperty('--primary', primary)
    root.style.setProperty('--side-size', prefs.sidebarWidth ? prefs.sidebarWidth + 'px' : 'var(--sidebar)')
    root.style.setProperty('--chat-size', (prefs.chatWidth || 430) + 'px')
    root.style.setProperty('--chat-font-size', readingSizes[prefs.chatTextSize].chat)
    root.style.setProperty('--code-font-size', readingSizes[prefs.codeTextSize].code)
  }, [prefs, theme])
  const [history, remember] = useState<{ before: Partial<Prefs>; after: Partial<Prefs> }>()
  const applyAppearance = (patch: Partial<Prefs>) => {
    const pairs = Object.keys(patch) as (keyof Prefs)[]
    const before = Object.fromEntries(pairs.map((key) => [key, prefs[key]]))
    sync(patch)
    remember({ before, after: patch })
  }
  // A manual edit or another tab may have changed a field since Apply.
  const undoAppearance =
    history &&
    Object.entries(history.after).every(
      ([key, value]) => JSON.stringify(prefs[key as keyof Prefs]) === JSON.stringify(value),
    )
      ? () => {
          sync(history.before)
          remember(undefined)
        }
      : undefined
  const update: Update = sync
  const view = (id: string, change: ProjectView) => sync({ projectViews: { [id]: change } }, true)
  return { theme, prefs, update, view, applyAppearance, undoAppearance, unsaved: unsaved || send.temporary }
}
export type WorkspacePrefs = ReturnType<typeof useSettings>

export function arrange(project: Project, prefs: Prefs): Worker[] {
  const view = prefs.projectViews[project.id] || {}
  const pins = new Set(view.pins)
  const pinOrder = view.pinOrder && new Map(view.pinOrder.map((id, i) => [id, i]))
  const rank = (w: Worker) =>
    project.issues.some((i) => !i.closed && i.worker === w.id)
      ? 0
      : w.run || project.tasks.some((t) => t.worker === w.id && t.status === 'working')
        ? 1
        : 2
  const recent = new Map(
    project.events
      .slice()
      .reverse()
      .map((e) => [e.worker, e.at]),
  )
  function position(w: Worker) {
    const i = view.order?.indexOf(w.id) ?? -1
    return i === -1 ? Infinity : i
  }
  return project.workers
    .filter((w) => !w.archived)
    .sort((a, b) => {
      const pin = Number(pins.has(b.id)) - Number(pins.has(a.id))
      if (pin) return pin
      if (pinOrder && pins.has(a.id)) {
        const diff = (pinOrder.get(a.id) ?? Infinity) - (pinOrder.get(b.id) ?? Infinity)
        if (diff) return diff
      }
      if (prefs.sort === 'name') return a.name.localeCompare(b.name)
      if (prefs.sort === 'recent') return (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0)
      if (prefs.sort === 'status') return rank(a) - rank(b)
      return position(a) - position(b) || 0
    })
}
