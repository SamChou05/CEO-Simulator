import {
  applyCommand,
  openDatabase,
  panes,
  sameStructure,
  validLayout,
  validReviewLayout,
  reviewKey,
} from './layout'
import type { Command, Content, Edit, Kind, Layout, Message, Project, Tab } from './model'

const tabLimit = 240
const messageLimit = 1000
const documentLimit = 100_000
const promptLimit = 4000
const replyLimit = 8000
const urlLimit = 4096
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const customSpace = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const contentFields = ['tab', 'revision', 'text', 'url', 'messages']
const layouts = 'layouts'
const contents = 'contents'
const undo = 'undo'

type UndoEdit = Pick<Edit, 'tab' | 'revision' | 'before'>
type UndoBatch = {
  revision: number
  previous: Layout
  // A text-only review needs no second layout. Older batches lack this field.
  applied?: Layout | null
  partial?: true
  edits: UndoEdit[]
}

function validSpace(space: unknown): space is string {
  return (
    typeof space === 'string' &&
    (['today', 'content', 'operations', 'coding'].includes(space) || customSpace.test(space))
  )
}

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype
}

function data(value: object, key: PropertyKey) {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  return descriptor?.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : undefined
}

function record(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every((key) => data(value, key))
  )
}

function list(value: unknown, limit: number): value is unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length > limit ||
    Reflect.ownKeys(value).length !== value.length + 1
  )
    return false
  for (let index = 0; index < value.length; index++) if (!data(value, index)) return false
  return true
}

function id(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value)
}

function revision(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function nextRevision(value: number) {
  if (value === Number.MAX_SAFE_INTEGER) throw new Error('This pane reached its revision limit.')
  return value + 1
}

function message(value: unknown): value is Message {
  if (!record(value, ['role', 'text'])) return false
  const { role, text } = value
  return (
    (role === 'user' || role === 'assistant') &&
    typeof text === 'string' &&
    text.length <= (role === 'user' ? promptLimit : replyLimit) &&
    !!text.trim() &&
    !/[\0\ud800-\udfff]/u.test(text)
  )
}

function validContent(value: unknown): value is Content {
  return (
    record(value, contentFields) &&
    id(value.tab) &&
    revision(value.revision) &&
    typeof value.text === 'string' &&
    value.text.length <= documentLimit &&
    typeof value.url === 'string' &&
    value.url.length <= urlLimit &&
    list(value.messages, messageLimit) &&
    value.messages.every(message)
  )
}

function bookmark(value: string) {
  if (!value) return true
  if (!/^https?:\/\//i.test(value) || /[\p{Cc}\\]/u.test(value)) return false
  try {
    const url = new URL(value)
    return !!url.hostname && !url.username && !url.password && !url.search && !url.hash
  } catch {
    return false
  }
}

function matchesKind(content: Content, kind: Kind | undefined) {
  switch (kind) {
    case 'document':
      return !content.url && !content.messages.length
    case 'chat':
      return !content.url && content.text.length <= promptLimit
    case 'browser':
    case 'connected':
      return !content.text && !content.messages.length && bookmark(content.url)
    default:
      return false
  }
}

function emptyContent(tab: string): Content {
  return { tab, revision: 0, text: '', url: '', messages: [] }
}

function isEmpty(content: Content) {
  return !content.text && !content.url && !content.messages.length
}

function edit(value: unknown): value is Edit {
  return (
    record(value, ['tab', 'revision', 'before', 'after']) &&
    id(value.tab) &&
    revision(value.revision) &&
    typeof value.before === 'string' &&
    value.before.length <= documentLimit &&
    typeof value.after === 'string' &&
    value.after.length <= documentLimit &&
    value.before !== value.after
  )
}

// applyCommand does the exact command validation. Only scalar data gets cloned into a pending review.
function command(value: unknown): value is Command {
  if (!plain(value) || typeof data(value, 'type')?.value !== 'string') return false
  const keys = Reflect.ownKeys(value)
  return (
    keys.length <= 4 &&
    keys.every((key) => {
      if (typeof key !== 'string') return false
      const descriptor = data(value, key)
      if (!descriptor) return false
      const field: unknown = descriptor.value
      return (
        field === undefined ||
        (typeof field === 'number' && Number.isFinite(field)) ||
        (typeof field === 'string' && field.length <= 160)
      )
    })
  )
}

function unique(values: readonly { tab: string }[]) {
  return new Set(values.map(({ tab }) => tab)).size === values.length
}

function projectTabs(project: Project) {
  return [...panes(project.root).flatMap((pane) => pane.tabs), ...project.parked]
}

function currentTabs(layout: Layout) {
  return tabMap(projectTabs(layout.projects.find(({ id }) => id === layout.current)!))
}

function tabMap(tabs: Tab[]) {
  return new Map(tabs.map((tab) => [tab.id, tab.kind]))
}

function allTabs(layout?: Layout) {
  return tabMap(layout?.projects.flatMap(projectTabs) ?? [])
}

function readLayout(raw: unknown, space: string) {
  if (raw === undefined) return
  if (!validLayout(raw, space)) throw new Error('The saved pane layout is unreadable.')
  return raw
}

function readContent(raw: unknown, tab: string, tabs: Map<string, Kind>) {
  if (raw === undefined) return emptyContent(tab)
  if (!validContent(raw) || raw.tab !== tab || raw.revision === 0 || !matchesKind(raw, tabs.get(tab)))
    throw new Error('A saved pane could not be read.')
  return raw
}

function staleLayout() {
  return Object.assign(new Error('The pane layout changed. Review the latest layout and try again.'), {
    name: 'StaleLayoutError',
  })
}

function staleContent() {
  return Object.assign(new Error('Pane content changed. Review the latest version and try again.'), {
    name: 'StaleContentError',
  })
}

function reviewedLayout(raw: unknown, space: string, baseRevision: number, project: string) {
  const layout = readLayout(raw, space)
  if (layout?.revision !== baseRevision || layout.current !== project) throw staleLayout()
  return layout
}

function baseIdentity(base: Layout) {
  const space: unknown = plain(base) ? data(base, 'space')?.value : undefined
  if (!validSpace(space) || !validLayout(base, space)) throw new Error('Choose a valid pane layout.')
  return { space, baseRevision: base.revision, project: base.current }
}

type Watch = <T>(request: IDBRequest<T>, use: (value: T) => void) => void

// Keep all dependent requests in IndexedDB callbacks so their transaction is active in WebKit.
async function transact<T>(
  stores: string[],
  mode: 'readonly' | 'readwrite',
  start: (tx: IDBTransaction, watch: Watch, finish: (result: T) => void) => void,
): Promise<T> {
  const db = await openDatabase()
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode, mode === 'readwrite' ? { durability: 'strict' } : undefined)
      let result: T
      let failure: unknown
      let finished = false
      function guarded(work: () => void) {
        try {
          work()
        } catch (error) {
          failure = error
          tx.abort()
        }
      }
      const watch: Watch = (request, use) => {
        request.onsuccess = () => guarded(() => use(request.result))
      }
      tx.onabort = () =>
        reject(failure ?? tx.error ?? new Error('Pane storage was interrupted. Retry the change.'))
      tx.oncomplete = () => {
        if (finished) resolve(result)
        else reject(new Error('The pane storage transaction did not finish.'))
      }
      guarded(() =>
        start(tx, watch, (value) => {
          result = value
          finished = true
        }),
      )
    })
  } finally {
    db.close()
  }
}

export async function loadContents(space: string): Promise<Record<string, Content>> {
  if (!validSpace(space)) throw new Error('Choose a valid workspace for pane content.')
  return transact([layouts, contents], 'readonly', (tx, watch, finish) => {
    watch(tx.objectStore(layouts).get(space), (raw) => {
      const tabs = allTabs(readLayout(raw, space))
      const result: Record<string, Content> = {}
      const range = IDBKeyRange.bound([space], [space + '\0'], false, true)
      watch(tx.objectStore(contents).openCursor(range), (cursor) => {
        if (!cursor) return finish(result)
        const key = cursor.primaryKey
        if (!Array.isArray(key) || key.length !== 2 || key[0] !== space || !id(key[1]))
          throw new Error('A saved pane key could not be read.')
        result[key[1]] = readContent(cursor.value, key[1], tabs)
        cursor.continue()
      })
    })
  })
}

export async function saveContent(space: string, content: Content): Promise<Content> {
  if (!validSpace(space) || !validContent(content)) throw new Error('Check the pane content and try again.')
  const copy = structuredClone(content)
  return transact([layouts, contents], 'readwrite', (tx, watch, finish) => {
    const store = tx.objectStore(contents)
    const key = [space, copy.tab]
    watch(tx.objectStore(layouts).get(space), (raw) => {
      const tabs = allTabs(readLayout(raw, space))
      if (!matchesKind(copy, tabs.get(copy.tab)))
        throw new Error('This content cannot be saved in that pane.')
      watch(store.get(key), (raw) => {
        if (readContent(raw, copy.tab, tabs).revision !== copy.revision) throw staleContent()
        const next = { ...copy, revision: nextRevision(copy.revision) }
        store.put(next, key)
        finish(next)
      })
    })
  })
}

// The immutable backup key doubles as the new tab ID. Retrying after a
// crash between commit and backup cleanup cannot create another tab.
export async function recoverContent(base: Layout, copyId: string, content: Content): Promise<Layout> {
  const { space, baseRevision, project } = baseIdentity(base)
  if (!id(copyId) || !validContent(content)) throw new Error('Check the local copy before opening it.')
  const copy = structuredClone(content)
  return transact([layouts, contents, undo], 'readwrite', (tx, watch, finish) => {
    const store = tx.objectStore(layouts)
    watch(store.get(space), (raw) => {
      const layout = reviewedLayout(raw, space, baseRevision, project)
      const owner = layout.projects.find((p) => p.id === project)!
      const source = projectTabs(owner).find((tab) => tab.id === copy.tab)
      if (!source || !matchesKind(copy, source.kind))
        throw new Error('This copy does not match a tab in this project.')
      if (allTabs(layout).has(copyId))
        throw new Error('This copy already has a tab. Check the saved tabs before discarding it.')
      const target =
        panes(owner.root).find((pane) => pane.tabs.some((t) => t.id === source.id))?.id ?? owner.focus
      const title =
        'Recovered · ' + Array.from(source.title).slice(0, 68).join('') + ' · ' + copyId.slice(0, 8)
      const next = applyCommand(layout, { type: 'add', pane: target, kind: source.kind, title })
      if (next === layout) throw new Error('There is no room for another tab. Your copy is still here.')
      // Only the new leaf and its new tab are mutated. The original chat
      // keeps its thread ID and the new chat starts with a distinct ID.
      const leaf = panes(next.projects.find((p) => p.id === project)!.root).find((p) => p.id === target)!
      leaf.tabs.at(-1)!.id = leaf.active = copyId
      next.revision = nextRevision(layout.revision)
      if (!validLayout(next, space)) throw staleLayout()
      const history = tx.objectStore(undo)
      watchReview(history, watch, layout, (batch, key) => {
        // Keep a still-current review undoable. Only extend the verified
        // structure with this new tab, leaving the reviewed navigation and
        // document revisions intact. Undo parks the new tab with its edits.
        if (plain(batch) && batch.applied !== null) {
          const review = readUndo(batch, space)
          if (review?.applied && matchesReview(review, layout)) {
            // IndexedDB preserves shared references between the original
            // and reviewed layout. Never modify the original tab list.
            const applied = structuredClone(review.applied)
            const prior = applied.projects.find((p) => p.id === project)!
            const destination = panes(prior.root).find((p) => p.id === target)!
            destination.tabs.push(leaf.tabs.at(-1)!)
            destination.active ||= copyId
            history.put({ ...review, applied }, key)
          } else history.delete(key)
        }
        tx.objectStore(contents).add({ ...copy, tab: copyId, revision: 1 }, [space, copyId])
        store.put(next)
        finish(next)
      })
    })
  })
}

function readTargets(
  store: IDBObjectStore,
  watch: Watch,
  space: string,
  tabs: Map<string, Kind>,
  ids: Set<string>,
  ready: (values: Map<string, Content>) => void,
) {
  const values = new Map<string, Content>()
  if (!ids.size) return ready(values)
  for (const tab of ids) {
    watch(store.get([space, tab]), (row) => {
      values.set(tab, readContent(row, tab, tabs))
      if (values.size === ids.size) ready(values)
    })
  }
}

// Read the layout and just the requested active sources in one snapshot.
// A moved or parked tab must never cause a read in another project.
export async function loadReviewSources(
  space: string,
  ids: string[],
): Promise<{ layout: Layout; rows: Record<string, Content> }> {
  if (!validSpace(space) || !list(ids, tabLimit) || !ids.every(id)) throw staleLayout()
  const requested = new Set(ids)
  return transact([layouts, contents], 'readonly', (tx, watch, finish) => {
    watch(tx.objectStore(layouts).get(space), (raw) => {
      const layout = readLayout(raw, space)
      if (!layout) throw staleLayout()
      const project = layout.projects.find((p) => p.id === layout.current)!
      const active = new Map<string, Kind>()
      for (const pane of panes(project.root)) {
        if (project.maximized && pane.id !== project.maximized) continue
        const tab = pane.tabs.find((tab) => tab.id === pane.active)
        if (tab && requested.has(tab.id) && (tab.kind === 'document' || tab.kind === 'chat'))
          active.set(tab.id, tab.kind)
      }
      readTargets(tx.objectStore(contents), watch, space, active, new Set(active.keys()), (values) =>
        finish({ layout, rows: Object.fromEntries(values) }),
      )
    })
  })
}

// An unsaved edit still carries the last saved revision. Compare the
// selected snapshot itself, including sources with no approved edit.
function sameSnapshot(saved: Content, expected: Content) {
  return (
    saved.revision === expected.revision &&
    saved.text === expected.text &&
    saved.url === expected.url &&
    saved.messages.length === expected.messages.length &&
    saved.messages.every(
      ({ role, text }, i) => role === expected.messages[i].role && text === expected.messages[i].text,
    )
  )
}

function watchReview(
  store: IDBObjectStore,
  watch: Watch,
  layout: Layout,
  use: (raw: unknown, key: IDBValidKey) => void,
) {
  watch(store.get(layout.space), (legacy) => {
    const key = reviewKey(legacy, layout.space, layout.current)
    if (key === layout.space) use(legacy, key)
    else watch(store.get(key), (raw) => use(raw, key))
  })
}

function owner(layout: Layout) {
  return layout.projects.find((p) => p.id === layout.current)!
}

function snapshot(layout: Layout) {
  return { ...layout, projects: [owner(layout)] }
}

export async function applyReview(
  base: Layout,
  commands: Command[],
  edits: Edit[],
  expected: Content[],
): Promise<Layout> {
  const { space, baseRevision, project } = baseIdentity(base)
  if (
    !list(commands, 8) ||
    !commands.every(command) ||
    !list(edits, tabLimit) ||
    !edits.every(edit) ||
    !unique(edits) ||
    !list(expected, tabLimit) ||
    !expected.every(validContent) ||
    !unique(expected) ||
    (!commands.length && !edits.length)
  )
    throw new Error('Choose valid pane changes to apply.')
  const approved = structuredClone({ commands, edits, expected })
  return transact([layouts, contents, undo], 'readwrite', (tx, watch, finish) => {
    const layoutStore = tx.objectStore(layouts)
    const contentStore = tx.objectStore(contents)
    watch(layoutStore.get(space), (raw) => {
      const previous = reviewedLayout(raw, space, baseRevision, project)
      const tabs = currentTabs(previous)
      for (const source of approved.expected) {
        const kind = tabs.get(source.tab)
        if (
          (kind !== 'document' && kind !== 'chat') ||
          !matchesKind(source, kind) ||
          (!source.revision && !isEmpty(source))
        )
          throw new Error('A reviewed source is outside the current project or invalid.')
      }
      const targets = new Set(approved.expected.map(({ tab }) => tab))
      if (approved.edits.some(({ tab }) => !targets.has(tab) || tabs.get(tab) !== 'document'))
        throw new Error('Review edits only apply to selected documents in the current project.')
      readTargets(contentStore, watch, space, tabs, targets, (values) => {
        if (approved.expected.some((source) => !sameSnapshot(values.get(source.tab)!, source)))
          throw staleContent()
        const changes = approved.edits.map(({ tab, revision, before, after }) => {
          const current = values.get(tab)!
          if (current.revision !== revision || current.text !== before) throw staleContent()
          return { ...current, revision: nextRevision(revision), text: after }
        })
        let next = previous
        for (const command of approved.commands) {
          if (command.type === 'project' || command.type === 'switch') throw staleLayout()
          const changed = applyCommand(next, command)
          // A prior step or the user may already have focused this pane.
          if (
            changed === next &&
            command.type === 'focus' &&
            command.pane === owner(next).focus &&
            record(command, ['type', 'pane'])
          )
            continue
          if (changed === next) throw new Error('A reviewed pane command no longer applies.')
          next = changed
        }
        const layoutChanged = next !== previous
        if (!layoutChanged && !changes.length) return finish(previous)
        next = { ...next, revision: nextRevision(previous.revision) }
        const batch: UndoBatch = {
          revision: next.revision,
          previous: snapshot(previous),
          applied: layoutChanged ? snapshot(next) : null,
          edits: changes.map(({ tab, revision }) => ({ tab, revision, before: values.get(tab)!.text })),
        }
        for (const content of changes) contentStore.put(content, [space, content.tab])
        layoutStore.put(next)
        const history = tx.objectStore(undo)
        watch(history.get(space), (legacy) => {
          if (reviewKey(legacy, space, project) === space) history.delete(space)
          history.put(batch, [space, project])
          finish(next)
        })
      })
    })
  })
}

function validUndoEdit(value: unknown): value is UndoEdit {
  return (
    record(value, ['tab', 'revision', 'before']) &&
    id(value.tab) &&
    revision(value.revision) &&
    value.revision > 0 &&
    typeof value.before === 'string' &&
    value.before.length <= documentLimit
  )
}

function readUndo(value: unknown, space: string): UndoBatch | undefined {
  if (value === undefined) return
  if (
    !(
      record(value, ['revision', 'previous', 'edits']) ||
      record(value, ['revision', 'previous', 'applied', 'edits']) ||
      (record(value, ['revision', 'previous', 'applied', 'edits', 'partial']) &&
        value.partial === true &&
        value.applied === null)
    ) ||
    !validReviewLayout(value.previous, space) ||
    !revision(value.revision) ||
    value.revision !== value.previous.revision + 1 ||
    !list(value.edits, tabLimit) ||
    !value.edits.every(validUndoEdit) ||
    !unique(value.edits)
  )
    throw new Error('The last pane review could not be read.')
  const { previous, edits, revision: appliedRevision } = value
  const tabs = currentTabs(previous)
  if (edits.some(({ tab }) => tabs.get(tab) !== 'document'))
    throw new Error('The last pane review is invalid.')
  const batch = { previous, edits, revision: appliedRevision }
  if (!Object.hasOwn(value, 'applied')) return batch
  if (value.applied === null && edits.length)
    return { ...batch, applied: null, ...(value.partial === true && { partial: true as const }) }
  if (
    !validReviewLayout(value.applied, space) ||
    value.applied.revision !== appliedRevision ||
    value.applied.current !== previous.current
  )
    throw new Error('The applied pane layout is invalid.')
  return { ...batch, applied: value.applied }
}

function matchesReview(batch: UndoBatch, current: Layout) {
  if (current.current !== batch.previous.current) return false
  if (batch.applied === undefined) return batch.revision === current.revision
  if (current.revision < batch.revision) return false
  // Text-only undo writes no layout fields. Verify ownership here and the
  // saved content revisions in the same transaction before restoring text.
  if (batch.applied === null) {
    const tabs = currentTabs(current)
    return batch.edits.every(({ tab }) => tabs.get(tab) === 'document')
  }
  return sameStructure(owner(batch.applied), owner(current))
}

// Restore the reviewed structure, then carry over navigation that changed
// since approval. A split or move can put a tab outside its restored pane.
function keepNavigation(restored: Project, applied: Project, current: Project) {
  const before = new Map(panes(applied.root).map((pane) => [pane.id, pane.active]))
  const targets = new Map(panes(restored.root).map((pane) => [pane.id, pane]))
  for (const { id, active } of panes(current.root)) {
    const target = targets.get(id)
    if (target && active !== before.get(id) && target.tabs.some((tab) => tab.id === active))
      target.active = active
  }
  // Focus and maximize travel together so undo cannot hide the focused pane.
  if (
    (current.focus !== applied.focus || current.maximized !== applied.maximized) &&
    targets.has(current.focus)
  ) {
    restored.focus = current.focus
    if (current.maximized && targets.has(current.maximized)) restored.maximized = current.maximized
    else delete restored.maximized
  }
}

function restoredLayout(previous: Layout, current: Layout, applied = current) {
  // Restore only the reviewed project. Other projects may have been created,
  // rearranged or independently reviewed since this approval.
  const restoredProject = structuredClone(owner(previous))
  const latest = owner(current)
  keepNavigation(restoredProject, owner(applied), latest)
  const priorTabs = currentTabs(previous)
  restoredProject.parked.push(...projectTabs(latest).filter(({ id }) => !priorTabs.has(id)))
  const projects = current.projects.map((project) => (project === latest ? restoredProject : project))
  const collapsed = current.collapsed === applied.collapsed ? previous.collapsed : current.collapsed
  const restored = { ...current, projects, collapsed, revision: nextRevision(current.revision) }
  if (!validLayout(restored, current.space))
    throw new Error('The pane layout can no longer be restored safely.')
  return restored
}

export async function undoReview(base: Layout): Promise<Layout> {
  const { space, baseRevision, project } = baseIdentity(base)
  return transact([layouts, contents, undo], 'readwrite', (tx, watch, finish) => {
    const contentStore = tx.objectStore(contents)
    const layoutStore = tx.objectStore(layouts)
    const history = tx.objectStore(undo)
    watch(layoutStore.get(space), (raw) => {
      const current = reviewedLayout(raw, space, baseRevision, project)
      watchReview(history, watch, current, (raw, key) => {
        const batch = readUndo(raw, space)
        if (!batch) throw new Error('There is no pane review to undo.')
        if (!matchesReview(batch, current)) throw staleLayout()
        const tabs = allTabs(current)
        const ids = new Set(batch.edits.map(({ tab }) => tab))
        if (batch.edits.some(({ tab }) => tabs.get(tab) !== 'document')) throw staleLayout()
        readTargets(contentStore, watch, space, tabs, ids, (values) => {
          if (batch.edits.some(({ tab, revision }) => values.get(tab)!.revision !== revision))
            throw staleContent()
          const restored =
            batch.applied === null
              ? { ...current, revision: nextRevision(current.revision) }
              : restoredLayout(batch.previous, current, batch.applied)
          for (const { tab, revision, before } of batch.edits) {
            contentStore.put({ ...values.get(tab)!, revision: nextRevision(revision), text: before }, [
              space,
              tab,
            ])
          }
          layoutStore.put(restored)
          history.delete(key)
          finish(restored)
        })
      })
    })
  })
}

export async function undoDetails(
  space: string,
): Promise<{ revision: number; appliedRevision: number; label: string; partial?: true } | undefined> {
  if (!validSpace(space)) throw new Error('Choose a valid workspace for the pane review.')
  return transact([layouts, contents, undo], 'readonly', (tx, watch, finish) => {
    watch(tx.objectStore(layouts).get(space), (raw) => {
      const layout = readLayout(raw, space)
      if (!layout) return finish(undefined)
      watchReview(tx.objectStore(undo), watch, layout, (raw) => {
        const batch = readUndo(raw, space)
        if (!batch || !matchesReview(batch, layout)) return finish(undefined)
        const tabs = allTabs(layout)
        if (batch.edits.some(({ tab }) => tabs.get(tab) !== 'document')) return finish(undefined)
        const ids = new Set(batch.edits.map(({ tab }) => tab))
        readTargets(tx.objectStore(contents), watch, space, tabs, ids, (values) => {
          if (batch.edits.some(({ tab, revision }) => values.get(tab)!.revision !== revision))
            return finish(undefined)
          const project = layout.projects.find(({ id }) => id === layout.current)!
          const names = projectTabs(project)
            .filter(({ id }) => ids.has(id))
            .map(({ title }) => title)
          if (batch.applied !== null) names.push('pane layout')
          finish({
            revision: layout.revision,
            appliedRevision: batch.revision,
            label:
              'Undo in ' +
              project.name +
              ' · ' +
              names.join(', ') +
              (batch.partial ? '. Keep the current pane layout.' : ''),
            ...(batch.partial && { partial: batch.partial }),
          })
        })
      })
    })
  })
}

export async function canUndoReview(space: string): Promise<boolean> {
  return !!(await undoDetails(space))
}
