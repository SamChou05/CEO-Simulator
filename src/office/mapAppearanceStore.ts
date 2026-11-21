const key = 'relay:map-appearance:v1'
export const headings = { task: 'Task', agent: 'Agent', role: 'Role', exchange: 'Exchange', live: 'Live' }
export const linkBadges = { labels: 'Labels', icons: 'Icons', counts: 'Counts' }
export const messageColors = { type: 'Type', sender: 'Sender', theme: 'Accent' }
export const grids = { dots: 'Dots', lines: 'Grid', plain: 'Plain' }
export const docks = { left: 'Left', right: 'Right', bottom: 'Bottom' }
export const inspectorLimits = { width: [284, 560], height: [155, 480] } as const
export const tones = { neutral: 'Neutral', blue: 'Blue', mint: 'Mint', lavender: 'Lavender', sand: 'Sand' }
export const detailLabels = {
  avatars: 'Avatars',
  model: 'Model and reasoning',
  account: 'Account names',
  checkout: 'Branch and checkout',
}
export type MapLook = {
  compact?: boolean
  previews?: boolean
  focusConnections?: boolean
  priorityLines?: boolean
  badges?: keyof typeof linkBadges
  messageColor?: keyof typeof messageColors
  heading: keyof typeof headings
  grid: keyof typeof grids
  tone: keyof typeof tones
  dock?: keyof typeof docks
  collapsed?: boolean
  inspectorWidth?: number
  inspectorHeight?: number
} & Record<keyof typeof detailLabels, boolean>

export const defaultMapLook: MapLook = {
  compact: false,
  previews: false,
  focusConnections: true,
  priorityLines: false,
  heading: 'task',
  badges: 'labels',
  messageColor: 'type',
  grid: 'dots',
  tone: 'neutral',
  dock: 'right',
  collapsed: false,
  inspectorWidth: undefined,
  inspectorHeight: undefined,
  avatars: true,
  model: true,
  account: true,
  checkout: true,
}

function validSize(value: number | undefined, [min, max]: readonly [number, number]) {
  return value === undefined || (Number.isInteger(value) && value >= min && value <= max)
}

export function validMapLook(value: unknown): value is MapLook {
  const look = value as MapLook | undefined
  return (
    typeof look?.heading === 'string' &&
    Object.hasOwn(headings, look.heading) &&
    typeof look.grid === 'string' &&
    Object.hasOwn(grids, look.grid) &&
    typeof look.tone === 'string' &&
    Object.hasOwn(tones, look.tone) &&
    (look.previews === undefined || typeof look.previews === 'boolean') &&
    (look.compact === undefined || typeof look.compact === 'boolean') &&
    (look.focusConnections === undefined || typeof look.focusConnections === 'boolean') &&
    (look.priorityLines === undefined || typeof look.priorityLines === 'boolean') &&
    (look.badges === undefined ||
      (typeof look.badges === 'string' && Object.hasOwn(linkBadges, look.badges))) &&
    (look.messageColor === undefined ||
      (typeof look.messageColor === 'string' && Object.hasOwn(messageColors, look.messageColor))) &&
    (look.dock === undefined || (typeof look.dock === 'string' && Object.hasOwn(docks, look.dock))) &&
    (look.collapsed === undefined || typeof look.collapsed === 'boolean') &&
    validSize(look.inspectorWidth, inspectorLimits.width) &&
    validSize(look.inspectorHeight, inspectorLimits.height) &&
    (Object.keys(detailLabels) as (keyof typeof detailLabels)[]).every((id) => typeof look[id] === 'boolean')
  )
}

export function readMapLook(): MapLook {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (validMapLook(saved)) return saved
  } catch {
    // The map remains usable with inaccessible or malformed settings.
  }
  return defaultMapLook
}

export function writeMapLook(look: MapLook) {
  localStorage.setItem(key, JSON.stringify(look))
  window.dispatchEvent(new Event('relay:map-appearance'))
}

export function observeMapLook(refresh: () => void) {
  const changed = (event: StorageEvent) => {
    if (!event.key || event.key === key) refresh()
  }
  window.addEventListener('storage', changed)
  window.addEventListener('relay:map-appearance', refresh)
  return () => {
    window.removeEventListener('storage', changed)
    window.removeEventListener('relay:map-appearance', refresh)
  }
}
