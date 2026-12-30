import { validApi, apiAllowedIn } from './component-api-spec.mjs'
import { operationKinds } from './component-contract.mjs'
// The model selects surfaces, never selectors. Keep approval dialogs, the
// preview controls and Settings outside every generated selector.
export const surfaces = {
  sidebar: '> .sidebar',
  brand: '> .sidebar .brand',
  search: '> .sidebar .open-search',
  navigation: '> .sidebar nav',
  navItem: '> .sidebar nav button',
  activeNav: '> .sidebar nav button.selected',
  sidebarFooter: '> .sidebar .side-bottom',
  project: '> .sidebar .side-project',
  thread: '> .sidebar :is(.agent-main,.st-open)',
  activeThread: '> .sidebar :is(.agent-link.active .agent-main,.st-open[aria-current=true])',
  header: '> main > header',
  projectTitle: '> main > header h1',
  views: '> main > header .seg.view',
  viewButton: '> main > header .seg.view button',
  primaryAction: '> main > header button.new',
  activity: '> main .feed',
  office: '> main .office .pan > div:first-child',
  desk: '> main .office .station',
  map: '> main .team-map',
  list: '> main .work',
  composer: '> main .first-assignment',
  composerInput: '> main .first-composer > textarea',
  composerTools: '> main .first-toolbar',
  send: '> main .first-send',
  chat: '> .panel-thread .rd-drawer',
  chatHeader: '> .panel-thread .rd-head',
  transcript: '> .panel-thread .rd-body',
  reply: '> .panel-thread .rd-chat .rd-md',
  userMessage: '> .panel-thread .rd-chat-user',
  chatInput: '> .panel-thread .rd-composer .rd-command-host',
  chatText: '> .panel-thread .rd-composer textarea',
}
export const deskSurfaces = {
  sidebar: '> .desk-side',
  brand: '> .desk-side .brand',
  navigation: '> .desk-side .space-links',
  navItem: '> .desk-side .space-links button',
  activeNav: '> .desk-side .space-links button[aria-current]',
  header: '> .desk-stage .desk-top',
  workspace: '> .desk-stage',
  title: '> .desk-stage .desk-heading h1',
  views: '> .desk-stage .desk-heading .seg',
  primaryAction: '> .desk-stage .desk-heading .btn.primary',
  card: '> .desk-stage :is(.ops-task,.cd-post,.desk-agenda > button)',
  editor: '> .desk-stage .desk-editor',
  composer: '> .desk-stage .desk-compose',
  composerInput: '> .desk-stage .desk-compose textarea',
  send: '> .desk-stage .desk-compose .primary',
}
export const deskValues = ['heading', 'text', 'clock']
export const locations = ['workspace', 'sidebar', 'chat', 'abovePrompt']
export const designLimits = {
  total: 80000,
  components: 4,
  source: 18000,
  id: 48,
  name: 64,
}
export const values = [
  'heading',
  'text',
  'project',
  'branch',
  'agents',
  'running',
  'queued',
  'completed',
  'openIssues',
  'progress',
  'clock',
]
export const shortcuts = [
  'inbox',
  'tasks',
  'messages',
  'activity',
  'map',
  'overview',
  'savedPrompts',
  'files',
  'git',
  'terminal',
  'teams',
  'missions',
  'nextAgent',
  'workspace',
  'brief',
]
export const paint = [
  'color',
  'background',
  'background-color',
  'background-image',
  'background-size',
  'background-position',
  'border',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'border-top',
  'border-bottom',
  'border-left',
  'border-right',
  'box-shadow',
  'text-shadow',
  'font-size',
  'font-family',
  'font-weight',
  'font-style',
  'line-height',
  'text-align',
  'letter-spacing',
  'text-transform',
  'padding',
  'padding-block',
  'padding-inline',
  'gap',
  'row-gap',
  'column-gap',
  'accent-color',
]
export const arrange = [
  'display',
  'flex-direction',
  'flex-wrap',
  'justify-content',
  'align-items',
  'grid-template-columns',
  'grid-column',
  'flex-grow',
  'align-self',
  'order',
]
const formats = [
  'linear-gradient',
  'radial-gradient',
  'conic-gradient',
  'repeating-linear-gradient',
  'repeating-radial-gradient',
  'rgb',
  'rgba',
  'hsl',
  'hsla',
  'oklch',
  'color-mix',
  'var',
  'repeat',
  'minmax',
  'clamp',
  'min',
  'max',
]

function balanced(value) {
  let depth = 0
  let quote = ''
  for (const ch of value) {
    if (quote) {
      if (ch === quote) quote = ''
      continue
    }
    if (ch === '"' || ch === "'") quote = ch
    if (ch === '(' && ++depth > 8) return false
    if (ch === ')' && --depth < 0) return false
  }
  return !quote && depth === 0
}

// One declaration per entry. No escapes, comments, imports, URLs, arbitrary
// variables, selectors, generated content, positioning or visibility changes.
export function declarations(css, layout = false) {
  if (typeof css !== 'string' || css.length > 1100) throw new Error('Expected a short style.')
  const entries = []
  for (const line of css.split(';')) {
    if (!line.trim()) continue
    const [key, value, ...extra] = line.split(':').map((v) => v.trim())
    if (
      extra.length ||
      !(paint.includes(key) || (layout && arrange.includes(key))) ||
      !value ||
      !balanced(value) ||
      !/^[a-zA-Z0-9.()%,#'"+ /_-]+$/.test(value) ||
      /[/][*]|--(?!accent\b|primary\b|surface\b|ink\b|bg\b|line\b|secondary\b|muted\b|tint\b)/i.test(value) ||
      [...value.matchAll(/([a-zA-Z0-9_-]+)\s*\(/g)].some(([, fn]) => !formats.includes(fn)) ||
      /\b(?:url|image|element|expression|attr|env|paint|src)\b/i.test(value) ||
      (key === 'display' && !['grid', 'flex', 'block', 'inline-flex'].includes(value)) ||
      (key === 'line-height' &&
        !/^(?:normal|1(?:\.\d+)?|2(?:\.0+)?|1[2-9]px|[23]\dpx|40px|1\d\d%|200%)$/.test(value)) ||
      (key === 'grid-column' && !/^(?:auto|(?:span )?[1-6](?: *\/ *(?:-1|(?:span )?[1-7]))?)$/.test(value)) ||
      (key === 'font-size' && !/^(?:1[0-9]|2[0-9]|3[0-6])(?:\.\d+)?px$/.test(value)) ||
      (key.startsWith('padding') &&
        !/^(?:0|(?:[0-9]|[12][0-9]|3[0-2])px)(?: (?:0|(?:[0-9]|[12][0-9]|3[0-2])px)){0,3}$/.test(value)) ||
      /(?:^|[\s,(+/-])(?:\d*\.)?\d+[eE][+-]?\d|\brepeat\s*\(\s*(?![1-6]\s*,|auto-(?:fill|fit)\s*,)/.test(
        value,
      ) ||
      [
        ...value.matchAll(/(-?[0-9.]+)(px|rem|em|r?lh|ch|ex|cm|mm|in|pc|[sdl]?v[hwib]|vmin|vmax|pt|fr)\b/gi),
      ].some(
        ([, n, u]) =>
          Math.abs(Number(n)) > (u.toLowerCase() === 'px' ? (key === 'border-radius' ? 9999 : 120) : 12),
      )
    )
      throw new Error('Unsupported design style. Try a simpler visual treatment.')
    entries.push([key, value])
  }
  return entries
}

function fields(data, keys) {
  return (
    !!data &&
    typeof data === 'object' &&
    !Array.isArray(data) &&
    Object.keys(data).length === keys.length &&
    keys.every((k) => Object.hasOwn(data, k))
  )
}
function text(value, size) {
  return typeof value === 'string' && value.length <= size && !/[\p{Cc}\p{Bidi_Control}]/u.test(value)
}

// Source is opaque data here. Only the isolated client runtime compiles it.
// Keep IDs unambiguous across revisions. Never accept saved state as part of
// the model's design, including when a prior design is submitted for a change.
function validComponents(components, space) {
  if (!Array.isArray(components) || components.length > designLimits.components) return false
  const ids = new Set()
  for (const component of components) {
    if (!component) return false
    const keys = ['id', 'name', 'location', 'source']
    // Older saved sources have no rights. Adding an operation also requires
    // declaring it, running preflight and a fresh host confirmation.
    if (Object.hasOwn(component, 'permissions')) {
      keys.push('permissions')
      const permissions = component.permissions
      if (
        !Array.isArray(permissions) ||
        permissions.length > operationKinds.length ||
        permissions.some((kind) => !operationKinds.includes(kind) || (space && kind !== 'api')) ||
        new Set(permissions).size !== permissions.length
      )
        return false
    }
    if (Object.hasOwn(component, 'apis')) {
      keys.push('apis')
      const apis = component.apis
      if (
        !Array.isArray(apis) ||
        apis.length > 3 ||
        apis.some((api) => !validApi(api) || !apiAllowedIn(api, space)) ||
        new Set(apis.map((a) => a.id)).size !== apis.length
      )
        return false
    }
    if (!!component.apis?.length !== !!component.permissions?.includes('api')) return false
    if (Object.hasOwn(component, 'checks')) {
      keys.push('checks')
      if (
        !Array.isArray(component.checks) ||
        component.checks.length > 8 ||
        component.checks.some(
          (step) =>
            !fields(step, ['id', 'value', 'expect', 'operation']) ||
            !text(step.id, 100) ||
            !step.id.trim() ||
            !text(step.value, 256) ||
            !text(step.expect, 256) ||
            (!step.expect.trim() && !step.operation) ||
            (step.operation !== '' && !component.permissions?.includes(step.operation)),
        )
      )
        return false
    }
    if (!fields(component, keys)) return false
    const { id, name, location, source } = component
    if (
      !text(id, designLimits.id) ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) ||
      ids.has(id) ||
      !text(name, designLimits.name) ||
      !name.trim() ||
      !locations.includes(location) ||
      typeof source !== 'string' ||
      source.length > designLimits.source ||
      !source.trim() ||
      /[\p{Cc}\p{Bidi_Control}]/u.test(source.replace(/[\t\r\n]/g, ''))
    )
      return false
    ids.add(id)
  }
  return true
}

// Check both model output and local storage. Reject the whole design on an
// unknown component so a partial layout cannot be kept as the original.
/** @param {string} [space] */
export function validDesign(data, space) {
  try {
    if (!data) return false
    const keys = ['name', 'summary', 'rules', 'panels']
    // Existing saved layouts predate code components.
    const withComponents = Object.hasOwn(data, 'components')
    if (withComponents) keys.push('components')
    const components = withComponents ? data.components : []
    if (
      !fields(data, keys) ||
      !text(data.name, designLimits.name) ||
      !data.name.trim() ||
      !text(data.summary, 300) ||
      !Array.isArray(data.rules) ||
      data.rules.length > 40 ||
      !Array.isArray(data.panels) ||
      data.panels.length > 6 ||
      !validComponents(components, space) ||
      (!data.rules.length && !data.panels.length && !components.length) ||
      JSON.stringify(data).length > designLimits.total
    )
      return false
    for (const rule of data.rules) {
      if (
        !fields(rule, ['target', 'css']) ||
        typeof rule.target !== 'string' ||
        !Object.hasOwn(space ? deskSurfaces : surfaces, rule.target) ||
        !declarations(rule.css).length
      )
        return false
    }
    for (const panel of data.panels) {
      if (
        !fields(panel, ['location', 'css', 'items']) ||
        !locations.includes(panel.location) ||
        !Array.isArray(panel.items) ||
        !panel.items.length ||
        panel.items.length > 10
      )
        return false
      declarations(panel.css, true)
      for (const item of panel.items) {
        if (
          !fields(item, ['kind', 'label', 'css']) ||
          !text(item.label, 100) ||
          !(space
            ? deskValues.includes(item.kind)
            : values.includes(item.kind) || shortcuts.includes(item.kind))
        )
          return false
        if (['text', 'heading'].includes(item.kind) && !item.label.trim()) return false
        declarations(item.css, true)
      }
    }
    return true
  } catch {
    return false
  }
}
