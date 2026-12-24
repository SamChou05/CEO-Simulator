import { newIntentKey } from './useIntentKey'
import { valid, type Layout } from './workspaceLayoutsStore'

const format = 'relay.workspace-layout'
const version = 1
const maxBytes = 16 * 1024

// Only the reviewed name can contain free text. Keep local names that resemble
// paths, addresses or machine identifiers out of the file and its filename.
export function shareableName(name: string) {
  return (
    name.length <= 60 &&
    !!name.trim() &&
    !/[/\\@:\p{Cc}\p{Bidi_Control}\p{Cs}\u2028\u2029]|[a-f0-9]{16}|[a-f0-9]{8}-[a-f0-9]{4}-/iu.test(name)
  )
}

// One field list per object for both directions. Ignore local extensions on
// export, reject them on import, and validate the resulting values with the
// same validators used by Settings and Quick search.
function fields<T extends object, K extends keyof T>(value: T, keys: K[], strict: boolean) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('The layout is missing settings or has an invalid format.')
  if (strict && Object.keys(value).some((key) => !keys.includes(key as K)))
    throw new Error('This layout contains unsupported fields. Choose a file exported by Relay.')
  const entries = keys.filter((k) => Object.hasOwn(value, k)).map((k) => [k, value[k]])
  return Object.fromEntries(entries) as Pick<T, K>
}

function portableFiles(files: NonNullable<Layout['files']>, strict: boolean) {
  const { side, width, frame } = fields(files, ['side', 'width', 'frame'], strict)
  return {
    side,
    width,
    frame: frame === undefined ? undefined : fields(frame, ['floating', 'x', 'y', 'width', 'height'], strict),
  }
}

function portableMap(map: NonNullable<Layout['map']>, strict: boolean) {
  const { view, zoom, look } = fields(map, ['view', 'zoom', 'look'], strict)
  return {
    zoom,
    view: view === undefined ? undefined : fields(view, ['layer', 'filter'], strict),
    look:
      look === undefined
        ? undefined
        : fields(
            look,
            [
              'compact',
              'previews',
              'focusConnections',
              'priorityLines',
              'badges',
              'messageColor',
              'heading',
              'grid',
              'tone',
              'dock',
              'collapsed',
              'inspectorWidth',
              'inspectorHeight',
              'avatars',
              'model',
            ],
            strict,
          ),
  }
}

function portable(value: Layout, strict: boolean) {
  const { name, page, focusMode, prefs, files, terminal, map, builder } = fields(
    value,
    ['name', 'page', 'focusMode', 'prefs', 'files', 'terminal', 'map', 'builder'],
    strict,
  )
  return {
    name,
    page,
    focusMode,
    builder:
      builder == null
        ? builder
        : fields(builder, ['grid', 'tone', 'agents', 'avatars', 'tinted', 'curved'], strict),
    prefs: fields(
      prefs,
      [
        'theme',
        'palette',
        'accentOverride',
        'color',
        'customAccent',
        'density',
        'uiMode',
        'composerPosition',
        'composerTools',
        'hiddenNav',
        'mainChat',
        'threadSidebar',
        'threadOrder',
        'chatTextSize',
        'codeTextSize',
        'room',
        'labels',
        'motion',
        'dock',
        'chatSide',
        'interfaceFont',
        'corners',
        'sidebarSide',
        'sidebarWidth',
        'chatWidth',
        'sidebar',
        'feed',
      ],
      strict,
    ),
    files: files === undefined ? undefined : portableFiles(files, strict),
    terminal: terminal === undefined ? undefined : fields(terminal, ['dock', 'height'], strict),
    map: map === undefined ? undefined : portableMap(map, strict),
  }
}

export function downloadLayout(layout: Layout, name: string) {
  if (!valid(layout) || !shareableName(name)) throw new Error('Check the layout and name before exporting.')
  const data = { format, version, layout: portable({ ...layout, name }, false) }
  const file = new Blob([JSON.stringify(data, null, 2) + '\n'], { type: 'application/json' })
  const link = document.createElement('a')
  link.download = 'relay-layout-v1.json'
  link.href = URL.createObjectURL(file)
  try {
    link.click()
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
}

export async function readLayoutFile(file: File, key: string): Promise<Layout> {
  if (file.size > maxBytes) throw new Error('Choose a layout file no larger than 16 KiB.')
  let data, text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    data = JSON.parse(text)
  } catch {
    throw new Error('Could not read this file. Choose a Relay layout in JSON format.')
  }
  // JSON.parse collapses duplicate fields. Count separators outside strings
  // before and after parsing so a second value cannot hide the first one.
  const count = (s: string) => s.replace(/"(?:[^"\\]|\\.)*"/g, '').split(':').length
  if (count(text) !== count(JSON.stringify(data))) throw new Error('Duplicate JSON fields are not allowed.')
  fields(data, ['format', 'version', 'layout'], true)
  if (data.format !== format) throw new Error('Choose a workspace layout exported by Relay.')
  if (data.version !== version) throw new Error('Relay can only import version 1 of workspace layouts.')
  const { map, ...rest } = portable(data.layout, true)
  const layout: Layout = {
    ...rest,
    id: newIntentKey(),
    map: map && {
      ...map,
      key,
      portable: true,
      // Keep visibility local when applying this layout.
      look: map.look && { ...map.look, account: false, checkout: false },
    },
  }
  if (!valid(layout))
    throw new Error('This layout has invalid settings. Check its appearance and panel sizes.')
  if (!shareableName(layout.name)) throw new Error('This layout needs a plain name without private details.')
  return { ...layout, name: layout.name.trim() }
}

export function suggestedName(name: string, layouts: Layout[]) {
  const used = new Set(layouts.map((row) => row.name.trim().toLowerCase()))
  let candidate = name
  for (let i = 2; used.has(candidate.toLowerCase()); i++) {
    const suffix = ' ' + i
    const stem = name
      .slice(0, 60 - suffix.length)
      .replace(/[\ud800-\udbff]$/, '')
      .trimEnd()
    candidate = stem + suffix
  }
  return candidate
}
