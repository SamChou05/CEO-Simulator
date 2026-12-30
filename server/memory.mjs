import { randomUUID } from 'node:crypto'
import { isProxy } from 'node:util/types'
import { proposeProcedures, workflowEvent } from './memory-procedures.mjs'
import { memoryStore } from './memory-store.mjs'

function invalid() {
  throw Object.assign(new Error('Check the memory request.'), { status: 400 })
}

// Destructuring must not invoke accessors or silently strip hidden fields
// before the store checks the exact action-specific payload.
function checkBody(body) {
  if (
    !body ||
    typeof body !== 'object' ||
    isProxy(body) ||
    Object.getPrototypeOf(body) !== Object.prototype ||
    !Object.hasOwn(body, 'space') ||
    !Object.hasOwn(body, 'action') ||
    !Reflect.ownKeys(body).every((key) => {
      const field = Object.getOwnPropertyDescriptor(body, key)
      return typeof key === 'string' && field.enumerable && Object.hasOwn(field, 'value')
    }) ||
    typeof body.space !== 'string'
  )
    invalid()
}

const sourceKey = (source) => JSON.stringify([source.kind, source.id, source.revision])
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

export function memoryService(db) {
  const store = memoryStore(db)
  const pending = new Map()

  function request(body) {
    checkBody(body)
    const { space, ...change } = body
    if (change.action === 'inspect' || change.action === 'status') {
      if (Object.keys(change).length !== 1) invalid()
      if (change.action === 'inspect') return store.inspect(space)
      const { read, contribute } = store.status(space)
      return { read, contribute }
    }
    if (change.action === 'recall') {
      if (Object.keys(change).length !== 2 || !Object.hasOwn(change, 'query')) invalid()
      return { items: store.retrieve(space, { query: change.query }) }
    }
    if (change.action === 'learn') {
      if (Object.keys(change).length !== 2 || typeof change.text !== 'string' || change.text.length > 1000)
        invalid()
      const snapshot = store.inspect(space)
      if (!snapshot.contribute)
        throw Object.assign(new Error('Turn on contribution before saving a preference.'), { status: 409 })
      // A retry after a lost response should not create a second preference.
      if (
        snapshot.items.some(
          (item) => item.sources[0]?.kind === 'guidance' && item.text === change.text.trim(),
        )
      )
        return snapshot
      const sources = [{ space, kind: 'guidance', id: randomUUID(), revision: 1 }]
      if (!store.record(space, { kind: 'preference', text: change.text, sources }))
        throw Object.assign(
          new Error('Enter up to 1,000 characters without credentials or hidden controls.'),
          {
            status: 400,
          },
        )
      return store.inspect(space)
    }
    if (change.action === 'completed') {
      // The desktop can report local completions, never write arbitrary
      // evidence or impersonate records owned by the server.
      const { source, sequence, corrections } = change
      if (
        Object.keys(change).length !== (Object.hasOwn(change, 'corrections') ? 4 : 3) ||
        (corrections !== undefined && !Array.isArray(corrections))
      )
        invalid()
      let event
      try {
        event = workflowEvent(source, sequence, corrections)
      } catch {
        invalid()
      }
      if (
        source.space !== space ||
        !['pane', 'today', 'linked'].includes(source.kind) ||
        !uuid.test(source.id) ||
        (source.kind === 'today' && space !== 'today')
      )
        invalid()
      return { recorded: !!recordCompletion(space, event) }
    }
    return store.act(space, change)
  }

  // Observation is optional. A bad hook, a full disk or a closed connection
  // must not fail the user's original save. Explicit requests still report errors.
  function remember(space, event) {
    try {
      return store.record(space, event)
    } catch {
      return undefined
    }
  }

  function consolidate(space, changed) {
    const { contribute, items } = store.inspect(space)
    if (!contribute) return
    const fresh = new Set()
    const known = new Set()
    for (const item of items) {
      if (item.scope !== 'workspace') continue
      if (item.kind === 'procedure') known.add(item.text)
      if (item.kind === 'event' && changed.get(item.id) === item.revision)
        fresh.add(sourceKey(item.sources[0]))
    }
    if (!fresh.size) return
    // Require a current completion from this batch. The store rechecks every
    // source revision and receipt, including corrections and forgotten steps.
    let remaining = 4
    for (const { text, sources } of proposeProcedures(items)) {
      if (known.has(text) || !sources.some((source) => fresh.has(sourceKey(source)))) continue
      if (store.record(space, { kind: 'procedure', text, sources })) known.add(text)
      if (--remaining === 0) break
    }
  }

  function schedule(space, id, revision) {
    let changed = pending.get(space)
    if (!changed) {
      changed = new Map()
      pending.set(space, changed)
      setImmediate(() => {
        pending.delete(space)
        try {
          consolidate(space, changed)
        } catch {
          // A workspace may have been retired or the database closed.
          // Keep the original completions and retry only with new evidence.
        }
      })
    }
    // Queue only opaque item IDs and revisions, up to the store's retention.
    changed.delete(id)
    changed.set(id, revision)
    if (changed.size > 100) changed.delete(changed.keys().next().value)
  }

  function recordCompletion(space, event) {
    const item = store.record(space, event)
    if (item) schedule(space, item.id, item.revision)
    return item
  }

  function completed(space, source, sequence, corrections = []) {
    try {
      return recordCompletion(space, workflowEvent(source, sequence, corrections))
    } catch {
      return undefined
    }
  }

  return { request, completed, remember }
}
