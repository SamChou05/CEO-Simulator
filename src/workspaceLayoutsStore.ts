import { validNavigation, interfaceFonts, corners } from './workspaceAppearance'
import { useMemo } from 'react'
import { readLocalText, useLocalText } from './localDrafts'
import { colors, validReadingSize, type Prefs } from './preferences'
import { validAccent } from './customAccent'
import { layoutColors, validPalette } from './workspaceColors'
import { titles, type Page } from './Work'
import {
  readMapArrangement,
  validMapPosition,
  writeMapArrangement,
  type MapPosition,
} from './office/mapArrangeStore'
import { readMapLook, validMapLook, writeMapLook, type MapLook } from './office/mapAppearanceStore'
import { readMapZoom, validMapZoom, writeMapZoom, type MapZoom } from './office/mapZoomStore'
import { captureMapView, validMapView, type MapView } from './office/mapVisit'
import { validTerminalDock, writeTerminalDock, type TerminalDockPrefs } from './terminal/terminalDock'
import { readFilesDock, validFilesDock, writeFilesDock, type FilesDockPrefs } from './FilesDock'

import {
  validBuilderLook,
  writeBuilderLook,
  builderOverride,
  type BuilderLook,
} from './missions/builderStyleStore'

const storageKey = 'relay:workspace-layouts:v1'

// Use the same allowlist in both directions. Explicit undefined widths clear a
// previous resize when restoring a layout captured at the responsive defaults.
type Appearance = Pick<
  Prefs,
  | 'theme'
  | 'palette'
  | 'accentOverride'
  | 'color'
  | 'customAccent'
  | 'density'
  | 'room'
  | 'labels'
  | 'motion'
  | 'dock'
  | 'sidebarWidth'
  | 'chatWidth'
  | 'feed'
> &
  Partial<
    Pick<
      Prefs,
      | 'uiMode'
      | 'chatTextSize'
      | 'codeTextSize'
      | 'chatSide'
      | 'interfaceFont'
      | 'corners'
      | 'sidebarSide'
      | 'composerPosition'
      | 'composerTools'
      | 'hiddenNav'
      | 'mainChat'
      | 'threadSidebar'
      | 'threadOrder'
    >
  >
export function appearance(source: Appearance, sidebar: boolean) {
  const { theme, color, density, room, labels, motion, dock, sidebarWidth, chatWidth } = source
  return {
    theme,
    ...layoutColors(source),
    ...(source.interfaceFont && { interfaceFont: source.interfaceFont }),
    ...(source.corners && { corners: source.corners }),
    ...(source.sidebarSide && { sidebarSide: source.sidebarSide }),
    ...(source.composerPosition && { composerPosition: source.composerPosition }),
    ...(source.composerTools !== undefined && { composerTools: source.composerTools }),
    ...(source.hiddenNav && { hiddenNav: source.hiddenNav }),
    ...(source.mainChat !== undefined && { mainChat: source.mainChat }),
    ...(source.threadSidebar !== undefined && { threadSidebar: source.threadSidebar }),
    ...(source.threadOrder && { threadOrder: source.threadOrder }),
    color,
    customAccent: source.customAccent,
    density,
    ...(source.uiMode && { uiMode: source.uiMode }),
    // Older layouts have no reading sizes. Keep the user's current values.
    ...(source.chatTextSize && { chatTextSize: source.chatTextSize }),
    ...(source.codeTextSize && { codeTextSize: source.codeTextSize }),
    room,
    labels,
    motion,
    dock,
    chatSide: source.chatSide ?? 'right',
    sidebarWidth,
    chatWidth,
    sidebar,
    feed: source.feed !== false,
  }
}
export type Layout = {
  id: string
  name: string
  page: Page
  focusMode: boolean
  prefs: ReturnType<typeof appearance>
  map?: {
    key: string
    positions?: MapPosition[]
    view?: MapView
    look?: MapLook
    zoom?: MapZoom
    portable?: true
  }
  builder?: BuilderLook | null
  terminal?: TerminalDockPrefs
  files?: FilesDockPrefs
}
export type LayoutControls = Pick<Layout, 'page' | 'focusMode'> & {
  sidebar: boolean
  feed: boolean
  mapKey: string
  focusStarter?: { name: Starter }
  restore: (layout: Layout, keepSettings: boolean) => boolean
}

function validWidth(width: number | undefined, min: number, max: number) {
  return width === undefined || (Number.isInteger(width) && width >= min && width <= max)
}

export function valid(row: Layout) {
  const p = row?.prefs
  return (
    typeof row?.id === 'string' &&
    row.id &&
    typeof row.name === 'string' &&
    row.name.trim() &&
    row.name.length <= 60 &&
    typeof row.page === 'string' &&
    Object.hasOwn(titles, row.page) &&
    typeof row.focusMode === 'boolean' &&
    typeof p?.color === 'string' &&
    Object.hasOwn(colors, p.color) &&
    (p.palette === undefined || validPalette(p.palette)) &&
    (p.accentOverride === undefined || typeof p.accentOverride === 'boolean') &&
    (p.customAccent === undefined || validAccent(p.customAccent)) &&
    ['light', 'dark', 'system'].includes(p.theme) &&
    ['comfortable', 'compact'].includes(p.density) &&
    (p.uiMode === undefined || p.uiMode === 'simple' || p.uiMode === 'full') &&
    (row.builder === undefined || row.builder === null || validBuilderLook(row.builder)) &&
    (p.chatTextSize === undefined || validReadingSize(p.chatTextSize)) &&
    (p.codeTextSize === undefined || validReadingSize(p.codeTextSize)) &&
    ['auto', 'day', 'night', 'plain'].includes(p.room) &&
    ['task', 'role', 'both'].includes(p.labels) &&
    [p.motion, p.dock, p.sidebar, p.feed].every((value) => typeof value === 'boolean') &&
    (p.interfaceFont === undefined || interfaceFonts.includes(p.interfaceFont)) &&
    (p.corners === undefined || corners.includes(p.corners)) &&
    (p.sidebarSide === undefined || p.sidebarSide === 'left' || p.sidebarSide === 'right') &&
    (p.composerPosition === undefined || ['bottom', 'center', 'top'].includes(p.composerPosition)) &&
    (p.hiddenNav === undefined || validNavigation(p.hiddenNav)) &&
    [p.composerTools, p.mainChat, p.threadSidebar].every(
      (value) => value === undefined || typeof value === 'boolean',
    ) &&
    (p.threadOrder === undefined || ['recent', 'oldest', 'attention'].includes(p.threadOrder)) &&
    (p.chatSide === undefined || p.chatSide === 'left' || p.chatSide === 'right') &&
    validWidth(p.sidebarWidth, 200, 340) &&
    validWidth(p.chatWidth, 360, 690) &&
    (row.terminal === undefined || validTerminalDock(row.terminal)) &&
    (row.files === undefined || validFilesDock(row.files)) &&
    (row.map === undefined ||
      (row.page === 'map' &&
        typeof row.map?.key === 'string' &&
        (row.map.view === undefined || validMapView(row.map.view)) &&
        (row.map.zoom === undefined || validMapZoom(row.map.zoom)) &&
        (row.map.look === undefined || validMapLook(row.map.look)) &&
        (row.map.portable === true
          ? row.map.positions === undefined && row.map.view?.group === undefined
          : Array.isArray(row.map.positions) && row.map.positions.every(validMapPosition))))
  )
}

function parse(text: string): Layout[] | undefined {
  try {
    const rows = JSON.parse(text || '[]')
    if (!Array.isArray(rows)) return
    const ids = new Set<string>()
    return rows.filter((item) => {
      if (!valid(item) || ids.has(item.id)) return false
      ids.add(item.id)
      return true
    })
  } catch {
    // Leave an unreadable library intact.
  }
}

// A shortcut may outlive its menu while a departure prompt is open.
// Compare only its target so edits to unrelated layouts don't cancel it.
export function matchesSavedLayout(layout: Layout) {
  const latest = parse(readLocalText(storageKey))?.find((row) => row.id === layout.id)
  return !!latest && JSON.stringify(latest) === JSON.stringify(layout)
}

// useLocalText keeps failed writes in memory. A retry must not overwrite
// a layout another tab saved while storage was full.
let temporaryBase: string | undefined
export function useLayoutLibrary() {
  const store = useLocalText(storageKey)
  const layouts = useMemo(() => parse(store.text), [store.text])
  // A menu can still be handling a click when another tab's storage event
  // is queued. A temporary library belongs to this tab only.
  function isCurrent() {
    try {
      return store.temporary || (localStorage.getItem(storageKey) ?? '') === store.text
    } catch {
      return false
    }
  }
  function write(next: Layout[]) {
    const current = localStorage.getItem(storageKey) ?? ''
    if (current !== (store.temporary ? temporaryBase : store.text)) return false
    temporaryBase = current
    store.setText(JSON.stringify(next))
    return true
  }
  function add(layout: Layout) {
    // Keep any records from newer versions that this browser skipped when
    // reading the library. Importing a file only prepends a new entry.
    if (!layouts || !valid(layout)) return false
    const rows = JSON.parse(store.text || '[]')
    return write([layout, ...rows])
  }
  return { layouts, temporary: store.temporary, write, add, isCurrent }
}

function applyMap(map: NonNullable<Layout['map']>, key: string) {
  // A quota error on a later write must not erase the current arrangement.
  // Use the regular writers so the visible map also picks up any rollback.
  const rollback: (() => void)[] = []
  function change<T>(read: (key: string) => T, write: (key: string, value: T) => void, next: T) {
    const before = read(key)
    write(key, next)
    rollback.push(() => {
      // Keep changes made by another tab in the meantime.
      if (JSON.stringify(read(key)) === JSON.stringify(next)) write(key, before)
    })
  }
  try {
    // Only restore positions and zoom for this project and mission.
    // A starter omits positions to preserve manual placement.
    if (map.key === key) {
      if (map.positions) change(readMapArrangement, writeMapArrangement, map.positions)
      if (map.zoom !== undefined) change(readMapZoom, writeMapZoom, map.zoom)
    }
    if (map.look && map.portable) {
      // A layout file cannot change the visibility of local account names or paths.
      const { account, checkout } = readMapLook()
      writeMapLook({ ...map.look, account, checkout })
    } else if (map.look) writeMapLook(map.look)
  } catch (error) {
    for (const undo of rollback.reverse()) {
      try {
        undo()
      } catch {
        // Storage itself may have become unavailable.
      }
    }
    throw error
  }
}

export function applyLayout(row: Layout, mapKey: string) {
  const prior = builderOverride()
  const setting = row.builder
  const changed = setting !== undefined && JSON.stringify(prior) !== JSON.stringify(setting)
  if (changed) writeBuilderLook(setting)
  try {
    if (row.map) applyMap(row.map, mapKey)
  } catch (error) {
    if (changed && JSON.stringify(builderOverride()) === JSON.stringify(setting)) writeBuilderLook(prior)
    throw error
  }
  if (row.terminal) writeTerminalDock(row.terminal)
  if (row.files) writeFilesDock(row.files)
  previous = undefined
  return appearance(row.prefs, row.prefs.sidebar)
}

type StarterView = {
  page: Page
  focusMode: boolean
  prefs: Partial<Pick<Layout['prefs'], 'feed' | 'sidebar' | 'density' | 'dock' | 'chatWidth' | 'chatSide'>>
  files?: FilesDockPrefs
  map?: { zoom?: MapZoom; look?: Partial<MapLook>; view?: MapView }
}
const starters = {
  'Team canvas': {
    page: 'map',
    focusMode: false,
    prefs: { sidebar: false },
    map: { zoom: 'fit', look: { collapsed: true } },
  },
  'Message flow': {
    page: 'map',
    focusMode: false,
    prefs: { sidebar: false },
    map: {
      zoom: 'fit',
      view: { layer: 'Messages' },
      look: {
        heading: 'exchange',
        priorityLines: false,
        messageColor: 'sender',
        previews: true,
        focusConnections: false,
        collapsed: false,
      },
    },
  },
  'Code review': {
    page: 'list',
    focusMode: false,
    prefs: { sidebar: false, feed: false, dock: true, chatSide: 'right', chatWidth: 380, density: 'compact' },
    files: { side: 'left', width: 360 },
  },
  'Activity watch': {
    page: 'office',
    focusMode: false,
    prefs: { sidebar: true, feed: true },
  },
  'Blocker watch': {
    page: 'map',
    focusMode: false,
    prefs: { sidebar: false },
    map: {
      zoom: 'fit',
      view: { layer: 'All' },
      look: { heading: 'task', compact: true, priorityLines: true, collapsed: false, badges: 'labels' },
    },
  },
  'Pending messages': {
    page: 'map',
    focusMode: false,
    prefs: { sidebar: false },
    map: {
      zoom: 'fit',
      view: { layer: 'Messages', filter: 'Pending' },
      look: { heading: 'exchange', previews: true, priorityLines: false, collapsed: false, badges: 'labels' },
    },
  },
} satisfies Record<string, StarterView>
export type Starter = keyof typeof starters
export const starterNames = Object.keys(starters) as Starter[]

// Keep one return point in this tab across closing and reopening Settings.
// It belongs to the original project and mission and contains only the
// preferences that the starter changes. A named restore supersedes it.
let previous: { key: string; name: Starter; view: StarterView } | undefined
export function lastStarter(key: string) {
  return previous?.key === key ? previous.name : undefined
}

export function switchStarter(
  name: Starter | undefined,
  prefs: Prefs,
  workspace: LayoutControls,
  keepSettings: boolean,
) {
  const { mapKey, page, focusMode, sidebar } = workspace
  const target: StarterView | undefined = name
    ? starters[name]
    : previous?.key === mapKey
      ? previous.view
      : undefined
  if (!target) return false
  const current = appearance(prefs, sidebar)
  const look = target.map?.look && readMapLook()
  const view = page === 'map' ? captureMapView(mapKey, true) : undefined
  const fields = Object.keys(target.prefs) as (keyof StarterView['prefs'])[]
  const before: StarterView = {
    page,
    focusMode,
    prefs: Object.fromEntries(fields.map((key) => [key, current[key]])),
    files: target.files && readFilesDock(),
    // Keep the temporary selection for Undo only, including when the
    // starter switches pages without changing the full board's zoom.
    map: look
      ? {
          zoom: readMapZoom(mapKey),
          look: Object.fromEntries(
            (Object.keys(target.map?.look ?? {}) as (keyof MapLook)[]).map((key) => [key, look[key]]),
          ),
          view: target.map?.view || view?.group ? view : undefined,
        }
      : view?.group
        ? { view }
        : undefined,
  }
  const restored = workspace.restore(
    {
      id: 'starter',
      name: name ?? 'Previous layout',
      page: target.page,
      focusMode: target.focusMode,
      prefs: { ...current, ...target.prefs },
      files: target.files,
      map: target.map && {
        key: mapKey,
        // Layer presets respect an active team selection. Undo restores
        // the original layer, message filter and group-specific zoom.
        view:
          name && target.map.view && view?.group
            ? { ...target.map.view, group: { ...view.group, zoom: 'fit' } }
            : target.map.view,
        look: look && { ...look, ...target.map.look },
        zoom: target.map.zoom,
      },
    },
    keepSettings,
  )
  if (restored) previous = name && { key: mapKey, name, view: before }
  return restored
}
