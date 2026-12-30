import type { Command, Kind, Layout, Node, Pane, Project, Tab } from './model'

const projectLimit = 12
const paneLimit = 12
const tabLimit = 240
export const projectNameLimit = 80
export const tabTitleLimit = 160
const minRatio = 0.15
const maxRatio = 0.85
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const customSpace = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const titles: Record<Kind, string> = {
  workspace: 'Workspace',
  chat: 'Chat',
  document: 'Document',
  browser: 'Browser',
  dashboard: 'Dashboard',
  app: 'App',
  coding: 'Coding',
  connected: 'Connected app',
}

function validSpace(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (value === 'today' ||
      value === 'coding' ||
      value === 'content' ||
      value === 'operations' ||
      customSpace.test(value))
  )
}

function id(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}

function label(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    !!value.trim() &&
    !/[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u.test(value)
  )
}

// Compare what the sidebar displays without rewriting any saved project name.
export function projectNameKey(name: string) {
  return name
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .trim()
    .replace(/\s+/gu, ' ')
    .toLowerCase()
}

export function nameProblem(layout: Layout, action: 'project' | 'rename', name: string) {
  const project = action === 'project'
  const limit = project ? projectNameLimit : tabTitleLimit
  if (name.length > limit) return `Use at most ${limit} characters.`
  const key = projectNameKey(name)
  if (!key) return project ? 'Enter a project name.' : 'Enter a tab name.'
  if (!label(name, limit)) return 'Remove hidden control characters from the name.'
  if (!project) return ''
  if (layout.projects.some((item) => projectNameKey(item.name) === key))
    return 'A project in this workspace already uses that name. Choose another name.'
  if (layout.projects.length >= projectLimit) return `This workspace already has ${projectLimit} projects.`
  return ''
}

function plain(value: unknown): value is object {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
}

function property(value: object, key: PropertyKey) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : undefined
}

function layoutSpace(value: unknown) {
  const space: unknown = plain(value) ? property(value, 'space')?.value : undefined
  return validSpace(space) ? space : undefined
}

function shape(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  return (
    plain(value) &&
    required.every((key) => !!property(value, key)) &&
    Reflect.ownKeys(value).every(
      (key) =>
        typeof key === 'string' &&
        (required.includes(key) || optional.includes(key)) &&
        !!property(value, key),
    )
  )
}

function array(value: unknown, limit: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > limit ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false
  for (let index = 0; index < value.length; index++) if (!property(value, index)) return false
  return true
}

function kind(value: unknown): value is Kind {
  return typeof value === 'string' && Object.hasOwn(titles, value)
}

function axis(value: unknown): value is 'row' | 'column' {
  return value === 'row' || value === 'column'
}

export function validLayout(raw: unknown, space: string): raw is Layout {
  return validateLayout(raw, space, false)
}

// A review can store just its owning project. Only the first project of a
// full layout contains the workspace tab. Never accept a snapshot as a layout.
export function validReviewLayout(raw: unknown, space: string): raw is Layout {
  return validateLayout(raw, space, true)
}

function validateLayout(raw: unknown, space: string, review: boolean): raw is Layout {
  if (
    !validSpace(space) ||
    !shape(raw, ['space', 'revision', 'current', 'projects', 'collapsed']) ||
    raw.space !== space ||
    typeof raw.revision !== 'number' ||
    !Number.isSafeInteger(raw.revision) ||
    raw.revision < 1 ||
    !id(raw.current) ||
    typeof raw.collapsed !== 'boolean' ||
    !array(raw.projects, projectLimit) ||
    !raw.projects.length
  )
    return false

  const ids = new Set<string>()
  let totalTabs = 0
  let workspaces = 0
  function takeId(value: unknown): value is string {
    if (!id(value)) return false
    const key = value.toLowerCase()
    if (ids.has(key)) return false
    ids.add(key)
    return true
  }

  function validTab(value: unknown, allowWorkspace: boolean): value is Tab {
    if (
      ++totalTabs > tabLimit ||
      !shape(value, ['id', 'kind', 'title'], ['threadId']) ||
      !takeId(value.id) ||
      !kind(value.kind) ||
      !label(value.title, tabTitleLimit)
    )
      return false
    if (value.kind === 'chat') return takeId(value.threadId)
    if (value.threadId !== undefined) return false
    return value.kind !== 'workspace' || (allowWorkspace && ++workspaces === 1)
  }

  function validNode(value: unknown, paneIds: Set<string>, allowWorkspace: boolean, depth = 0): boolean {
    if (depth >= paneLimit || !plain(value)) return false
    switch (property(value, 'type')?.value) {
      case 'pane': {
        if (
          !shape(value, ['type', 'id', 'tabs', 'active']) ||
          !takeId(value.id) ||
          paneIds.size >= paneLimit ||
          !array(value.tabs, tabLimit)
        )
          return false
        paneIds.add(value.id)
        if (!value.tabs.length) return depth === 0 && value.active === ''
        if (!value.tabs.every((tab) => validTab(tab, allowWorkspace))) return false
        return value.tabs.some((tab) => tab.id === value.active)
      }
      case 'split':
        return (
          shape(value, ['type', 'id', 'axis', 'ratio', 'first', 'second']) &&
          takeId(value.id) &&
          axis(value.axis) &&
          typeof value.ratio === 'number' &&
          value.ratio >= minRatio &&
          value.ratio <= maxRatio &&
          validNode(value.first, paneIds, allowWorkspace, depth + 1) &&
          validNode(value.second, paneIds, allowWorkspace, depth + 1)
        )
      default:
        return false
    }
  }

  let hasCurrent = false
  for (const [index, project] of raw.projects.entries()) {
    if (
      !shape(project, ['id', 'name', 'root', 'focus', 'parked'], ['maximized']) ||
      !takeId(project.id) ||
      !label(project.name, projectNameLimit) ||
      !id(project.focus) ||
      !array(project.parked, tabLimit) ||
      !project.parked.every((tab) => validTab(tab, false))
    )
      return false
    const paneIds = new Set<string>()
    if (
      !validNode(project.root, paneIds, index === 0) ||
      !paneIds.has(project.focus) ||
      (project.maximized !== undefined && (!id(project.maximized) || !paneIds.has(project.maximized)))
    )
      return false
    if (project.id === raw.current) hasCurrent = true
  }
  return hasCurrent && (workspaces === 1 || (review && raw.projects.length === 1))
}

function newTab(kind: Kind, title = titles[kind]): Tab {
  const tab = { id: crypto.randomUUID(), kind, title }
  return kind === 'chat' ? { ...tab, threadId: crypto.randomUUID() } : tab
}

function newPane(tab: Tab): Pane {
  return { type: 'pane', id: crypto.randomUUID(), tabs: [tab], active: tab.id }
}

function newProject(name: string, kind: 'workspace' | 'chat'): Project {
  const root = newPane(newTab(kind))
  return { id: crypto.randomUUID(), name, root, focus: root.id, parked: [] }
}

export function freshLayout(space: string): Layout {
  if (!validSpace(space)) throw new Error('Choose a valid workspace for this layout.')
  const project = newProject('Main', 'workspace')
  return { space, revision: 1, current: project.id, projects: [project], collapsed: false }
}

export function panes(node: Node): Pane[] {
  const result: Pane[] = []
  function collect(current: Node) {
    if (current.type === 'pane') result.push(current)
    else {
      collect(current.first)
      collect(current.second)
    }
  }
  collect(node)
  return result
}

export function visibleTab(project: Project, tab: string) {
  return panes(project.root)
    .find((pane) => pane.active === tab && (!project.maximized || project.maximized === pane.id))
    ?.tabs.find((item) => item.id === tab)
}

const commandKeys = {
  project: ['name'],
  switch: ['project'],
  sidebar: [],
  focus: ['pane'],
  activate: ['tab'],
  close: ['tab'],
  restore: ['tab'],
  add: ['pane', 'kind'],
  split: ['pane', 'axis', 'kind'],
  move: ['tab', 'pane'],
  resize: ['split', 'ratio'],
  maximize: ['pane'],
  rename: ['tab', 'title'],
} as const

function validCommand(value: unknown): value is Command {
  if (!plain(value)) return false
  const type = property(value, 'type')?.value
  if (typeof type !== 'string' || !Object.hasOwn(commandKeys, type)) return false
  const keys = commandKeys[type as keyof typeof commandKeys]
  const optional = type === 'add' ? ['title'] : type === 'rename' ? ['expectedTitle'] : []
  if (!shape(value, ['type', ...keys], optional)) return false
  switch (type) {
    case 'project':
      return label(value.name, projectNameLimit)
    case 'switch':
      return id(value.project)
    case 'sidebar':
      return true
    case 'focus':
    case 'maximize':
      return id(value.pane)
    case 'activate':
    case 'close':
    case 'restore':
      return id(value.tab)
    case 'add':
      return (
        id(value.pane) && kind(value.kind) && (value.title === undefined || label(value.title, tabTitleLimit))
      )
    case 'split':
      return id(value.pane) && axis(value.axis) && kind(value.kind)
    case 'move':
      return id(value.tab) && id(value.pane)
    case 'resize':
      return id(value.split) && typeof value.ratio === 'number' && Number.isFinite(value.ratio)
    case 'rename':
      return (
        id(value.tab) &&
        label(value.title, tabTitleLimit) &&
        (value.expectedTitle === undefined || label(value.expectedTitle, tabTitleLimit))
      )
    default:
      return false
  }
}

function replacePane(
  root: Node,
  paneId: string,
  replace: (pane: Pane) => Node | undefined,
): Node | undefined {
  if (root.type === 'pane') return root.id === paneId ? replace(root) : root
  const first = replacePane(root.first, paneId, replace)
  const second = replacePane(root.second, paneId, replace)
  if (!first) return second
  if (!second) return first
  return first === root.first && second === root.second ? root : { ...root, first, second }
}

function resize(root: Node, split: string, ratio: number): Node {
  if (root.type === 'pane') return root
  if (root.id === split) return root.ratio === ratio ? root : { ...root, ratio }
  const first = resize(root.first, split, ratio)
  const second = resize(root.second, split, ratio)
  return first === root.first && second === root.second ? root : { ...root, first, second }
}

function focus(project: Project, pane: string, root = project.root): Project {
  if (project.maximized && project.maximized !== pane) {
    const { maximized: _maximized, ...rest } = project
    return { ...rest, root, focus: pane }
  }
  return project.focus === pane && project.root === root ? project : { ...project, root, focus: pane }
}

function insert(project: Project, pane: Pane, tab: Tab): Project {
  const root = replacePane(project.root, pane.id, (pane) => ({
    ...pane,
    active: tab.id,
    tabs: [...pane.tabs, tab],
  }))!
  return focus(project, pane.id, root)
}

function remove(root: Node, pane: Pane, tab: string): Node {
  const index = pane.tabs.findIndex((value) => value.id === tab)
  const tabs = pane.tabs.filter((value) => value.id !== tab)
  if (!tabs.length && root.type !== 'pane') return replacePane(root, pane.id, () => undefined)!
  // The last pane still provides a destination for opening or restoring a tab.
  const active = pane.active === tab ? ((tabs[index] ?? tabs.at(-1))?.id ?? '') : pane.active
  return replacePane(root, pane.id, (pane) => ({ ...pane, tabs, active }))!
}

function projectCommand(project: Project, command: Command): Project {
  const leaves = panes(project.root)
  const pane = 'pane' in command ? leaves.find((pane) => pane.id === command.pane) : undefined
  const origin =
    'tab' in command ? leaves.find((pane) => pane.tabs.some(({ id }) => id === command.tab)) : undefined
  const tab = origin?.tabs.find(({ id }) => 'tab' in command && id === command.tab)
  switch (command.type) {
    case 'focus':
      return pane ? focus(project, pane.id) : project
    case 'maximize': {
      if (!pane) return project
      if (project.maximized === pane.id) {
        const { maximized: _maximized, ...rest } = project
        return rest
      }
      return { ...project, focus: pane.id, maximized: pane.id }
    }
    case 'activate': {
      if (!origin) return project
      const root =
        origin.active === command.tab
          ? project.root
          : replacePane(project.root, origin.id, (pane) => ({ ...pane, active: command.tab }))!
      return focus(project, origin.id, root)
    }
    case 'add':
      return pane && command.kind !== 'workspace'
        ? insert(project, pane, newTab(command.kind, command.title?.trim()))
        : project
    case 'split': {
      if (!pane || command.kind === 'workspace' || leaves.length >= paneLimit) return project
      const second = newPane(newTab(command.kind))
      const root = replacePane(project.root, pane.id, (first) => ({
        type: 'split',
        id: crypto.randomUUID(),
        axis: command.axis,
        ratio: 0.5,
        first,
        second,
      }))!
      return focus(project, second.id, root)
    }
    case 'move': {
      if (!pane || !origin || !tab || pane.id === origin.id) return project
      return insert({ ...project, root: remove(project.root, origin, tab.id) }, pane, tab)
    }
    case 'close': {
      if (!origin || !tab || tab.kind === 'workspace') return project
      const root = remove(project.root, origin, tab.id)
      const remaining = panes(root)
      const focused = remaining.some((pane) => pane.id === project.focus)
        ? project.focus
        : remaining[Math.min(leaves.indexOf(origin), remaining.length - 1)].id
      const updated = { ...project, parked: [...project.parked, tab] }
      if (project.maximized && !remaining.some((pane) => pane.id === project.maximized))
        delete updated.maximized
      return { ...updated, root, focus: focused }
    }
    case 'restore': {
      const tab = project.parked.find((tab) => tab.id === command.tab)
      const pane = leaves.find((pane) => pane.id === project.focus)!
      return tab
        ? insert({ ...project, parked: project.parked.filter(({ id }) => id !== tab.id) }, pane, tab)
        : project
    }
    case 'resize': {
      const ratio = Math.min(maxRatio, Math.max(minRatio, command.ratio))
      const root = resize(project.root, command.split, ratio)
      return root === project.root ? project : { ...project, root }
    }
    case 'rename': {
      const title = command.title.trim()
      if (!origin || !tab || tab.title === title) return project
      // A queued dialog submission may run after another window changed the layout.
      if (command.expectedTitle !== undefined && visibleTab(project, tab.id)?.title !== command.expectedTitle)
        return project
      const root = replacePane(project.root, origin.id, (pane) => ({
        ...pane,
        tabs: pane.tabs.map((value) => (value.id === tab.id ? { ...value, title } : value)),
      }))!
      return { ...project, root }
    }
    default:
      return project
  }
}

export function applyCommand(layout: Layout, command: Command): Layout {
  const space = layoutSpace(layout)
  if (!space || !validLayout(layout, space) || !validCommand(command)) return layout
  if (command.type === 'sidebar') return { ...layout, collapsed: !layout.collapsed }
  if (command.type === 'switch') {
    return command.project !== layout.current && layout.projects.some(({ id }) => id === command.project)
      ? { ...layout, current: command.project }
      : layout
  }
  let next: Layout
  if (command.type === 'project') {
    // Older layouts may already contain matching names. Keep all their IDs
    // usable and reject collisions only when creating another project.
    if (nameProblem(layout, 'project', command.name)) return layout
    const project = newProject(command.name.trim(), 'chat')
    next = { ...layout, current: project.id, projects: [...layout.projects, project] }
  } else {
    const current = layout.projects.find(({ id }) => id === layout.current)!
    const project = projectCommand(current, command)
    if (project === current) return layout
    next = { ...layout, projects: layout.projects.map((value) => (value === current ? project : value)) }
  }
  return validLayout(next, layout.space) ? next : layout
}

const databaseName = 'relay-panes'
const storeName = 'layouts'

// Switching projects, collapsing the sidebar, focusing a pane and inspecting
// tabs do not change the reviewed structure.
export function sameStructure(left: Project, right: Project) {
  const structure = (project: Project) =>
    JSON.stringify(project, (key, value) =>
      key === 'focus' || key === 'active' || key === 'maximized' ? undefined : value,
    )
  return structure(left) === structure(right)
}

// Older builds stored one batch per workspace. Keep that record available
// only to its owner, until it is replaced or consumed.
export function reviewKey(legacy: unknown, space: string, project: string) {
  const previous = plain(legacy) && property(legacy, 'previous')?.value
  return plain(previous) && property(previous, 'current')?.value === project ? space : [space, project]
}

function retireLayout(store: IDBObjectStore, space: string, project: string) {
  const legacy = store.get(space)
  legacy.onsuccess = () => {
    const key = reviewKey(legacy.result, space, project)
    const batch = store.get(key)
    batch.onsuccess = () => {
      const review = batch.result
      if (!review || review.applied === null) return
      // Never revive layout undo after moving a split back. Text can still
      // be restored after its own ownership and revision checks.
      if (review.edits?.length) store.put({ ...review, applied: null, partial: true }, key)
      else store.delete(key)
    }
  }
}

export function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    let blocked = false
    request.onblocked = () => {
      blocked = true
      reject(new Error('Pane layout storage is busy.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else {
        const db = request.result
        db.createObjectStore(storeName, { keyPath: 'space' })
        db.createObjectStore('contents')
        db.createObjectStore('undo')
      }
    }
    request.onerror = () => reject(request.error ?? new Error('Could not open pane layout storage.'))
    request.onsuccess = () => {
      const db = request.result
      if (blocked) db.close()
      else {
        db.onversionchange = () => db.close()
        resolve(db)
      }
    }
  })
}

async function changeLayout(space: string, prepare: (prior?: Layout) => Layout): Promise<Layout> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction([storeName, 'undo'], 'readwrite', { durability: 'strict' })
      const store = tx.objectStore(storeName)
      let result: Layout
      let failure: unknown
      tx.onabort = () => reject(failure ?? tx.error ?? new Error('Saving the pane layout was interrupted.'))
      tx.oncomplete = () => resolve(result)
      const request = store.get(space)
      request.onsuccess = () => {
        try {
          const prior: unknown = request.result
          if (prior !== undefined && !validLayout(prior, space))
            throw new Error('The saved pane layout is unreadable.')
          result = prepare(prior)
          if (result !== prior) {
            for (const project of prior?.projects ?? []) {
              const next = result.projects.find((item) => item.id === project.id)
              if (!next || !sameStructure(project, next))
                retireLayout(tx.objectStore('undo'), space, project.id)
            }
            store.put(result)
          }
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
    })
  } finally {
    db.close()
  }
}

export async function loadLayout(space: string): Promise<Layout> {
  if (!validSpace(space)) throw new Error('Choose a valid workspace for this layout.')
  return changeLayout(space, (prior) => prior ?? freshLayout(space))
}

export async function saveLayout(base: Layout, next: Layout): Promise<Layout> {
  const space = layoutSpace(base)
  if (!space || !validLayout(base, space) || !validLayout(next, space) || next.revision !== base.revision)
    throw new Error('The pane layout is invalid.')
  const revision = base.revision
  if (revision === Number.MAX_SAFE_INTEGER) throw new Error('The pane layout reached its revision limit.')
  const saved = structuredClone({ ...next, revision: revision + 1 })
  return changeLayout(space, (prior) => {
    if (prior?.revision !== revision) {
      const error = new Error('The pane layout changed in another window. Reload and try again.')
      error.name = 'StaleLayoutError'
      throw error
    }
    return saved
  })
}
