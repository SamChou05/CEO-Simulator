import { protectWork } from '../protectWork'
import { validRecordDate } from '../../server/component-api-spec.mjs'
import { kinds, type Change, type Fields, type Item, type Kind, type Project, type View } from './model'

const databaseName = 'relay-linked'
const storeName = 'projects'
const itemLimit = 100
const viewLimit = 6
const inputLimit = 100000
const fields = ['title', 'body', 'date', 'owner', 'status'] as const
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const singleLineControls = /[\p{Cc}\p{Cs}\p{Bidi_Control}\u2028\u2029]/u
const textControls = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cs}]/u
const bidiControls = /\p{Bidi_Control}/u

type UndoItem = Omit<Change, 'reason'>
type Undo = { revision: number; changes: UndoItem[]; views?: View[] }
type SavedProject = { project: Project; undo?: Undo }
type ErrorCode = 'invalid' | 'missing' | 'stale' | 'dirty' | 'no-undo' | 'corrupt' | 'storage'

class LinkedStoreError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
    this.name = 'LinkedStoreError'
  }
}

const stale = () =>
  new LinkedStoreError('stale', 'This project changed. Refresh it and review the changes again.')

function record(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    Object.getPrototypeOf(value) === Object.prototype &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Reflect.ownKeys(value).every((key) => {
      if (typeof key !== 'string' || (!required.includes(key) && !optional.includes(key))) return false
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      return !!descriptor?.enumerable && Object.hasOwn(descriptor, 'value')
    })
  )
}

function list<T>(value: unknown, limit: number, check: (element: unknown) => element is T): value is T[] {
  if (!Array.isArray(value) || value.length > limit || Reflect.ownKeys(value).length !== value.length + 1)
    return false
  for (let index = 0; index < value.length; index++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, index)
    if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value') || !check(descriptor.value))
      return false
  }
  return true
}

function id(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function nextRevision(value: number) {
  if (!revision(value + 1)) throw new LinkedStoreError('invalid', 'This project reached its revision limit.')
  return value + 1
}

function label(value: unknown, limit: number, required = true): value is string {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    (!required || !!value.trim()) &&
    !singleLineControls.test(value)
  )
}

function text(value: unknown, limit: number): value is string {
  return typeof value === 'string' && value.length <= limit && !textControls.test(value)
}

function kind(value: unknown): value is Kind {
  return kinds.some((known) => known === value)
}

function field(key: keyof Fields, value: unknown) {
  if (key === 'title') return label(value, 160)
  if (key === 'body') return text(value, 16000) && !bidiControls.test(value)
  if (key === 'date') return validRecordDate(value)
  return label(value, 100, false)
}

function source(value: unknown) {
  return (
    record(value, ['file', 'row', 'text']) &&
    label(value.file, 255) &&
    !/[\\/:]/.test(value.file) &&
    revision(value.row) &&
    value.row <= inputLimit + 1 &&
    text(value.text, inputLimit)
  )
}

function item(value: unknown): value is Item {
  return (
    record(value, ['id', 'revision', 'kind', 'links', ...fields], ['source']) &&
    id(value.id) &&
    revision(value.revision) &&
    kind(value.kind) &&
    list(value.links, itemLimit - 1, id) &&
    new Set(value.links).size === value.links.length &&
    !value.links.includes(value.id) &&
    fields.every((key) => field(key, value[key])) &&
    (!Object.hasOwn(value, 'source') || source(value.source))
  )
}

function items(value: unknown): value is Item[] {
  if (!list(value, itemLimit, item)) return false
  const known = new Set(value.map(({ id }) => id))
  return known.size === value.length && value.every(({ links }) => links.every((link) => known.has(link)))
}

function view(value: unknown): value is View {
  return (
    record(value, ['name', 'kinds', 'layout'], ['labels']) &&
    label(value.name, 48) &&
    list(value.kinds, kinds.length, kind) &&
    value.kinds.length > 0 &&
    new Set(value.kinds).size === value.kinds.length &&
    (value.layout === 'list' || value.layout === 'timeline' || value.layout === 'board') &&
    (!Object.hasOwn(value, 'labels') || viewLabels(value.labels))
  )
}

function viewLabels(value: unknown) {
  return (
    record(value, [], fields) && fields.every((key) => !Object.hasOwn(value, key) || label(value[key], 48))
  )
}

function views(value: unknown): value is View[] {
  return (
    list(value, viewLimit, view) &&
    new Set(value.map(({ name }) => name.trim().toLowerCase())).size === value.length
  )
}

function project(value: unknown): value is Project {
  return (
    record(value, ['id', 'name', 'revision', 'items', 'views']) &&
    id(value.id) &&
    label(value.name, 48) &&
    revision(value.revision) &&
    items(value.items) &&
    views(value.views)
  )
}

function patch(value: unknown): value is Partial<Fields> {
  return (
    record(value, [], fields) &&
    Object.keys(value).length > 0 &&
    fields.every((key) => !Object.hasOwn(value, key) || field(key, value[key]))
  )
}

function change(value: unknown): value is Change {
  return (
    record(value, ['id', 'revision', 'patch', 'reason']) &&
    id(value.id) &&
    revision(value.revision) &&
    patch(value.patch) &&
    text(value.reason, 1000) &&
    !!value.reason.trim() &&
    !bidiControls.test(value.reason)
  )
}

function undoItem(value: unknown): value is UndoItem {
  return (
    record(value, ['id', 'revision', 'patch']) &&
    id(value.id) &&
    revision(value.revision) &&
    patch(value.patch)
  )
}

function uniqueTargets(rows: readonly { id: string }[]) {
  return new Set(rows.map(({ id }) => id)).size === rows.length
}

function undo(value: unknown, revision: number): value is Undo {
  return (
    record(value, ['revision', 'changes'], ['views']) &&
    value.revision === revision &&
    list(value.changes, itemLimit, undoItem) &&
    uniqueTargets(value.changes) &&
    (value.changes.length > 0 || Object.hasOwn(value, 'views')) &&
    (!Object.hasOwn(value, 'views') || views(value.views))
  )
}

function saved(value: unknown): SavedProject {
  if (value === undefined) throw new LinkedStoreError('missing', 'This project could not be found.')
  if (
    !record(value, ['project'], ['undo']) ||
    !project(value.project) ||
    (Object.hasOwn(value, 'undo') && !undo(value.undo, value.project.revision))
  )
    throw new LinkedStoreError('corrupt', 'This saved project could not be read.')
  return { project: value.project, undo: value.undo as Undo | undefined }
}

function openDatabase() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    let blocked = false
    const request = indexedDB.open(databaseName, 1)
    request.onblocked = () => {
      blocked = true
      reject(new LinkedStoreError('storage', 'Project storage is busy in another window.'))
    }
    request.onupgradeneeded = () => {
      if (blocked) request.transaction?.abort()
      else request.result.createObjectStore(storeName, { keyPath: 'project.id' })
    }
    request.onerror = () => reject(new LinkedStoreError('storage', 'Could not open project storage.'))
    request.onsuccess = () => {
      if (blocked) request.result.close()
      else resolve(request.result)
    }
  })
}

async function transact<R, T>(
  mode: 'readonly' | 'readwrite',
  request: (store: IDBObjectStore) => IDBRequest<R>,
  complete: (value: R, store: IDBObjectStore) => T,
): Promise<T> {
  const protect = mode === 'readwrite' ? protectWork() : undefined
  protect?.(true)
  let db: IDBDatabase | undefined
  try {
    db = await openDatabase()
    const tx = db.transaction(storeName, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
    return await new Promise<T>((resolve, reject) => {
      let value: T
      let failure: unknown
      tx.oncomplete = () => resolve(value)
      tx.onabort = () => reject(failure)
      const store = tx.objectStore(storeName)
      const first = request(store)
      first.onsuccess = () => {
        // Queue mutations in the read callback while the transaction is active in WebKit.
        try {
          value = complete(first.result, store)
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
    })
  } catch (error) {
    if (error instanceof LinkedStoreError) throw error
    throw new LinkedStoreError('storage', 'Could not complete the change in local project storage.')
  } finally {
    protect?.(false)
    db?.close()
  }
}

function baseRevisions(base: Project) {
  if (!project(base)) throw new LinkedStoreError('invalid', 'The project revision is invalid.')
  return {
    id: base.id,
    revision: base.revision,
    items: new Map(base.items.map(({ id, revision }) => [id, revision])),
  }
}

function currentTargets(project: Project, base: ReturnType<typeof baseRevisions>, changes: UndoItem[]) {
  const current = new Map(project.items.map(({ id, revision }) => [id, revision]))
  return changes.every(({ id, revision }) => current.get(id) === revision && base.items.get(id) === revision)
}

function sameViews(a: View[], b: View[]) {
  return (
    a.length === b.length &&
    a.every(({ name, layout, kinds, labels }, index) => {
      const other = b[index]
      return (
        name === other.name &&
        layout === other.layout &&
        kinds.length === other.kinds.length &&
        kinds.every((kind, index) => kind === other.kinds[index]) &&
        fields.every((field) => labels?.[field] === other.labels?.[field])
      )
    })
  )
}

export function projectOrder(a: Project, b: Project) {
  return a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
}

export async function listProjects(): Promise<Project[]> {
  return transact(
    'readonly',
    (store) => store.getAll(),
    (rows) => rows.map((row) => saved(row).project).sort(projectOrder),
  )
}

export async function loadProject(projectId: string): Promise<Project> {
  if (!id(projectId)) throw new LinkedStoreError('invalid', 'The project ID is invalid.')
  return transact(
    'readonly',
    (store) => store.get(projectId),
    (row) => saved(row).project,
  )
}

export async function createProject(name: string, initial: Item[]): Promise<Project> {
  if (!label(name, 48) || !items(initial) || initial.some(({ revision }) => revision !== 1))
    throw new LinkedStoreError('invalid', 'Check the project name, records and links before creating it.')
  const project: Project = {
    id: crypto.randomUUID(),
    name,
    revision: 1,
    items: structuredClone(initial),
    views: [
      { name: 'All work', kinds: [...kinds], layout: 'list' },
      { name: 'Timeline', kinds: [...kinds], layout: 'timeline' },
      { name: 'Tasks', kinds: ['task'], layout: 'board' },
      { name: 'Updates', kinds: ['update'], layout: 'list' },
    ],
  }
  return transact(
    'readwrite',
    (store) => store.add({ project }),
    () => project,
  )
}

export async function applyChanges(base: Project, changes: Change[], nextViews?: View[]): Promise<Project> {
  const expected = baseRevisions(base)
  if (
    !list(changes, itemLimit, change) ||
    !uniqueTargets(changes) ||
    (nextViews !== undefined && !views(nextViews))
  )
    throw new LinkedStoreError('invalid', 'The selected project changes or views are invalid.')
  const selected = structuredClone(changes)
  const approvedViews = nextViews && structuredClone(nextViews)
  const patches = new Map(selected.map(({ id, patch }) => [id, patch]))
  return transact(
    'readwrite',
    (store) => store.get(expected.id),
    (row, store) => {
      const { project } = saved(row)
      if (project.revision !== expected.revision || !currentTargets(project, expected, selected))
        throw stale()
      const previous: UndoItem[] = []
      const updatedItems = project.items.map((item) => {
        const patch = patches.get(item.id)
        if (!patch) return item
        const before: Partial<Fields> = {}
        for (const key of fields)
          if (Object.hasOwn(patch, key) && patch[key] !== item[key]) before[key] = item[key]
        if (!Object.keys(before).length) return item
        const revision = nextRevision(item.revision)
        previous.push({ id: item.id, revision, patch: before })
        return { ...item, ...patch, revision }
      })
      const updatedViews =
        approvedViews && !sameViews(project.views, approvedViews) ? approvedViews : undefined
      if (!previous.length && !updatedViews) return project
      const revision = nextRevision(project.revision)
      const updated = { ...project, revision, items: updatedItems, views: updatedViews ?? project.views }
      const undo: Undo = { revision, changes: previous, ...(updatedViews && { views: project.views }) }
      store.put({ project: updated, undo })
      return updated
    },
  )
}

export async function undoLast(base: Project, dirtyIds: string[]): Promise<Project> {
  const expected = baseRevisions(base)
  if (!list(dirtyIds, itemLimit, id))
    throw new LinkedStoreError('invalid', 'The edited record IDs are invalid.')
  const dirty = new Set(dirtyIds)
  return transact(
    'readwrite',
    (store) => store.get(expected.id),
    (row, store) => {
      const { project, undo } = saved(row)
      if (project.revision !== expected.revision) throw stale()
      if (!undo) throw new LinkedStoreError('no-undo', 'There is no project change to undo.')
      if (!currentTargets(project, expected, undo.changes)) throw stale()
      if (undo.changes.some(({ id }) => dirty.has(id)))
        throw new LinkedStoreError(
          'dirty',
          'Undo is blocked by an unfinished draft. Open the draft under Unfinished and discard it only if you no longer need it.',
        )
      const restore = new Map(undo.changes.map(({ id, patch }) => [id, patch]))
      const restored = {
        ...project,
        revision: nextRevision(project.revision),
        items: project.items.map((item) => {
          const patch = restore.get(item.id)
          return patch ? { ...item, ...patch, revision: nextRevision(item.revision) } : item
        }),
        views: undo.views ?? project.views,
      }
      store.put({ project: restored })
      return restored
    },
  )
}

// Keep the prior values out of the availability check's result. Only the
// explicit confirmation needs the patch, read again at the reviewed revision.
export async function undoInfo(base: Project): Promise<{ ids: string[]; views: boolean } | undefined> {
  const undo = await undoPreview(base)
  if (undo) return { ids: undo.changes.map(({ id }) => id), views: undo.views !== undefined }
}

export async function undoPreview(base: Project): Promise<Undo | undefined> {
  const expected = baseRevisions(base)
  return transact(
    'readonly',
    (store) => store.get(expected.id),
    (row) => {
      const { project, undo } = saved(row)
      if (!undo || project.revision !== expected.revision || !currentTargets(project, expected, undo.changes))
        return
      return undo
    },
  )
}
