import { useLayoutEffect, useRef, useState } from 'react'
import { useLocalText } from './localDrafts'
import { changes, mergePreferences } from './preferenceChanges'
import type { Project, Worker } from './types'
import type { Page } from './Work'

export const colors = {
  Violet: ['#6755e7', '#ae9cff'],
  Blue: ['#3064d7', '#87b1ff'],
  Teal: ['#087f75', '#69d9c5'],
  Rose: ['#bf3874', '#f99ec7'],
  Orange: ['#c05214', '#ffac78'],
  Graphite: ['#424558', '#c2c5db'],
}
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
  lastThread: ['Last other thread', 'mod+shift+1'],
} as const
export type Command = keyof typeof bindings
export const commands = Object.keys(bindings) as Command[]
export type Hue = keyof typeof colors
export type ProjectView = {
  tool?: Command
  label?: string
  group?: string
  color?: Hue
  pin?: boolean
  pins?: string[]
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
export type Prefs = {
  foldedGroups?: string[]
  savedViews: SavedView[]
  theme: 'dark' | 'light' | 'system'
  color: Hue
  start: Page | 'last'
  density: 'comfortable' | 'compact'
  sort: 'manual' | 'recent' | 'name' | 'status'
  motion: boolean
  room: 'auto' | 'day' | 'night' | 'plain'
  labels: 'task' | 'role' | 'both'
  send: 'enter' | 'mod'
  dock: boolean
  showDemo: boolean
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
  start: 'last',
  density: 'comfortable',
  sort: 'manual',
  motion: true,
  room: 'auto',
  labels: 'task',
  savedViews: [],
  dock: true,
  send: 'enter',
  showDemo: true,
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
    id === 'lastThread' &&
    prefs.keys[id] === undefined &&
    commands.some((other) => prefs.keys[other] === bindings[id][1])
  )
    return ''
  return prefs.keys[id] ?? bindings[id][1]
}
export function displayKey(value: string) {
  if (!value) return ''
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
    if (
      !prefs.keys ||
      !prefs.projectViews ||
      !Array.isArray(prefs.savedViews) ||
      !Object.hasOwn(colors, prefs.color)
    )
      return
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
    root.dataset.density = prefs.density
    root.dataset.motion = prefs.motion ? 'on' : 'off'
    root.style.setProperty('--accent', colors[prefs.color][theme === 'dark' ? 1 : 0])
    root.style.setProperty('--primary', colors[prefs.color][0])
    root.style.setProperty('--side-size', prefs.sidebarWidth ? prefs.sidebarWidth + 'px' : 'var(--sidebar)')
    root.style.setProperty('--chat-size', (prefs.chatWidth || 430) + 'px')
  }, [prefs, theme])
  const update: Update = sync
  const view = (id: string, change: ProjectView) => sync({ projectViews: { [id]: change } }, true)
  return { theme, prefs, update, view, unsaved: unsaved || send.temporary }
}
export type WorkspacePrefs = ReturnType<typeof useSettings>

export function arrange(project: Project, prefs: Prefs): Worker[] {
  const view = prefs.projectViews[project.id] || {}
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
      const pin = Number(!!view.pins?.includes(b.id)) - Number(!!view.pins?.includes(a.id))
      if (pin) return pin
      if (prefs.sort === 'name') return a.name.localeCompare(b.name)
      if (prefs.sort === 'recent') return (recent.get(b.id) ?? 0) - (recent.get(a.id) ?? 0)
      if (prefs.sort === 'status') return rank(a) - rank(b)
      return position(a) - position(b) || 0
    })
}
