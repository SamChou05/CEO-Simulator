// Bundled for QuickJS only. React owns component identity, hooks and updates.
// This renderer has no browser objects. It emits a tree of data for the host.
import React from 'react'
import Reconciler from 'react-reconciler'
import { ConcurrentRoot, DiscreteEventPriority } from 'react-reconciler/constants'

const noop = () => {}
const no = () => false
const unchanged = (x) => x
const root = { children: [] }
let nextId = 1,
  priority = 0
// Shared with the scheduler in the guest bundle (frontend-plugin.mjs).
const queue = relayJobs
function remove(parent, child) {
  const i = parent.children.indexOf(child)
  if (i >= 0) parent.children.splice(i, 1)
}
function append(parent, child) {
  remove(parent, child)
  parent.children.push(child)
}
function insert(parent, child, before) {
  remove(parent, child)
  parent.children.splice(parent.children.indexOf(before), 0, child)
}
const renderer = Reconciler({
  rendererVersion: React.version,
  rendererPackageName: 'relay-workspace',
  supportsMutation: true,
  isPrimaryRenderer: true,
  getPublicInstance: unchanged,
  getRootHostContext: () => root,
  getChildHostContext: unchanged,
  prepareForCommit: noop,
  resetAfterCommit: noop,
  finalizeInitialChildren: no,
  shouldSetTextContent: no,
  createInstance: (tag, props) => ({ tag, props, id: nextId++, children: [] }),
  createTextInstance: (text) => ({ text }),
  commitTextUpdate: (node, _, text) => (node.text = text),
  commitUpdate: (node, tag, old, props) => (node.props = props),
  appendInitialChild: append,
  appendChild: append,
  appendChildToContainer: append,
  removeChild: remove,
  removeChildFromContainer: remove,
  insertBefore: insert,
  insertInContainerBefore: insert,
  clearContainer: (node) => (node.children.length = 0),
  detachDeletedInstance: noop,
  resetTextContent: noop,
  hideInstance: (n) => (n.hidden = true),
  unhideInstance: (n) => (n.hidden = false),
  hideTextInstance: (n) => (n.hidden = true),
  unhideTextInstance: (n) => (n.hidden = false),
  supportsMicrotasks: true,
  scheduleMicrotask: (fn) => queue.push(fn),
  noTimeout: -1,
  getCurrentUpdatePriority: () => priority,
  setCurrentUpdatePriority: (p) => (priority = p),
  resolveUpdatePriority: () => DiscreteEventPriority,
  shouldAttemptEagerTransition: no,
  maySuspendCommit: no,
  maySuspendCommitOnUpdate: no,
  maySuspendCommitInSyncRender: no,
  HostTransitionContext: React.createContext(null),
  NotPendingTransition: null,
})
let failure
const fail = (e) => {
  failure = e
}
const container = renderer.createContainer(
  root,
  ConcurrentRoot,
  null,
  false,
  null,
  '',
  fail,
  fail,
  fail,
  noop,
)
const handlers = new Map()
function serialize(node) {
  if (node.text !== undefined) return node.text
  const props = {}
  for (const [key, v] of Object.entries(node.props)) {
    if (key === 'children' || key === 'ref' || v == null) continue
    if (typeof v === 'function') {
      if (key !== 'onClick' && key !== 'onChange') throw Error('Unsupported event')
      handlers.set(node.id + ':' + key, v)
      props[key] = true
    } else props[key] = v
  }
  return {
    id: node.id,
    tag: node.tag,
    props,
    children: node.children.filter((c) => !c.hidden).map(serialize),
  }
}
const checkpointLimit = 131072
const frameLimit = 512000
const unsupportedCheckpoint = new Error('Unsupported workspace checkpoint.')

// Encode only data properties and bound the work even when state never reaches
// the visible tree. JSON.stringify alone can omit, coerce or execute values.
function encodeData(value, limit = checkpointLimit) {
  const seen = new Set()
  const parts = []
  let size = 0
  function append(part) {
    size += part.length
    if (size > limit) throw unsupportedCheckpoint
    parts.push(part)
  }
  function quoted(text) {
    if (text.length > limit - size) throw unsupportedCheckpoint
    append(JSON.stringify(text))
  }
  function property(object, key, depth) {
    const field = Object.getOwnPropertyDescriptor(object, key)
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) throw unsupportedCheckpoint
    write(field.value, depth + 1)
  }
  function write(value, depth) {
    if (depth > 64) throw unsupportedCheckpoint
    if (typeof value === 'string') return quoted(value)
    if (value === null || typeof value === 'boolean') return append(String(value))
    if (typeof value === 'number' && Number.isFinite(value))
      return append(Object.is(value, -0) ? '-0' : String(value))
    if (typeof value !== 'object' || seen.has(value)) throw unsupportedCheckpoint
    seen.add(value)
    const proto = Object.getPrototypeOf(value)
    if (Array.isArray(value)) {
      const length = value.length
      if (
        proto !== Array.prototype ||
        length > (limit - size) / 2 ||
        Reflect.ownKeys(value).length !== length + 1
      )
        throw unsupportedCheckpoint
      append('[')
      for (let i = 0; i < length; i++) {
        if (i) append(',')
        property(value, i, depth)
      }
      return append(']')
    }
    if (proto !== Object.prototype) throw unsupportedCheckpoint
    append('{')
    let first = true
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || key === '__proto__') throw unsupportedCheckpoint
      if (!first) append(',')
      first = false
      quoted(key)
      append(':')
      property(value, key, depth)
    }
    append('}')
  }
  try {
    write(value, 0)
    return parts.join('')
  } catch {
    return undefined
  }
}

function recordKey(recordId, field) {
  for (const id of [recordId, field]) {
    if (typeof id !== 'string' || !id.length || id.length > 128 || id !== id.trim())
      throw Error('Use stable record and field identifiers between 1 and 128 characters.')
  }
  return JSON.stringify([recordId, field])
}

function encodeCheckpoint(root, entries) {
  if (!root) return
  if (!entries.size) return root.length ? encodeData(root) : undefined
  const records = []
  let size = 0
  for (const { recordId, field, data } of entries.values()) {
    size += recordId.length + field.length + data.length
    if (size > checkpointLimit) return
    records.push([recordId, field, JSON.parse(data)])
  }
  return encodeData({ version: 1, root, records })
}

function decodeCheckpoint(raw) {
  if (typeof raw !== 'string' || raw.length > checkpointLimit) throw unsupportedCheckpoint
  const value = JSON.parse(raw)
  if (Array.isArray(value)) {
    if (!value.length || !encodeData(value)) throw unsupportedCheckpoint
    return { root: value, entries: new Map() }
  }
  if (
    !value ||
    value.version !== 1 ||
    Object.keys(value).length !== 3 ||
    !Object.hasOwn(value, 'version') ||
    !Object.hasOwn(value, 'root') ||
    !Object.hasOwn(value, 'records') ||
    !Array.isArray(value.root) ||
    !Array.isArray(value.records) ||
    !value.records.length ||
    !encodeData(value)
  )
    throw unsupportedCheckpoint
  const entries = new Map()
  for (const row of value.records) {
    if (!Array.isArray(row) || row.length !== 3) throw unsupportedCheckpoint
    const [recordId, field, data] = row
    const key = recordKey(recordId, field)
    if (entries.has(key)) throw unsupportedCheckpoint
    entries.set(key, { recordId, field, data: encodeData(data) })
  }
  return { root: value.root, entries }
}

const recordContext = React.createContext(null)
function recordData(value) {
  // An oversized edit can stay in the live session even if it can't be saved.
  const data = encodeData(value, Infinity)
  if (data === undefined) throw Error('Record state must be plain JSON data.')
  return data
}

let tracking
function stateHook(hook, args, resumedArgs) {
  const frame = tracking
  if (!frame?.renderingRoot) {
    if (frame?.resume) throw unsupportedCheckpoint
    if (frame) frame.unsupported = true
    return hook(...args)
  }
  if (frame.resume) {
    const index = frame.values.length
    if (index >= frame.resume.length) throw unsupportedCheckpoint
    args = resumedArgs(frame.resume[index])
  }
  const state = hook(...args)
  frame.values.push(state[0])
  return state
}

const workspaceReact = {
  ...React,
  useState(initial) {
    return stateHook(React.useState, [initial], (saved) => [saved])
  },
  useReducer(reducer, initial, init) {
    return stateHook(React.useReducer, [reducer, initial, init], (saved) => [reducer, saved])
  },
  useRecordState(recordId, field, initial) {
    const access = React.useContext(recordContext)
    if (!access) throw Error('Use record state in a Workspace component.')
    const key = recordKey(recordId, field)
    const data = access.read(key) ?? recordData(initial)
    return [JSON.parse(data), (update) => access.write(key, recordId, field, data, update)]
  },
}
// These hooks can keep separate mutable state or run callbacks during a
// fresh mount. Leave the app usable, but decline a partial checkpoint.
for (const name of [
  'useRef',
  'useActionState',
  'useOptimistic',
  'useTransition',
  'useDeferredValue',
  'useSyncExternalStore',
  'useEffect',
  'useLayoutEffect',
  'useInsertionEffect',
  'useImperativeHandle',
]) {
  const hook = React[name]
  if (typeof hook !== 'function') continue
  workspaceReact[name] = (...args) => {
    if (tracking?.resume) throw unsupportedCheckpoint
    if (tracking) tracking.unsupported = true
    return hook(...args)
  }
}
export { workspaceReact as React }

export function start(Workspace) {
  let request = null,
    clicking = false,
    editing = false,
    result = null,
    started = false,
    unsupported = false,
    entries = new Map()
  // Even an unedited record can have a unique-looking field label when
  // its peers are filtered out. Keep the hint through memoized renders.
  let usesRecords = false
  const read = (key) => {
    usesRecords = true
    return entries.get(key)?.data
  }
  function write(key, recordId, field, initial, update) {
    if (!editing) throw Error('Edit record state from an onClick or onChange handler.')
    const current = read(key)
    // Updaters receive a private copy of the latest value, even if the setter
    // was captured by an earlier render or used twice in one handler.
    const value = typeof update === 'function' ? update(JSON.parse(current ?? initial)) : update
    const data = recordData(value)
    if (data === current) return
    entries.set(key, { recordId, field, data })
    // Changing context identity also refreshes consumers behind React.memo.
    access = { read, write }
  }
  let access = { read, write }
  function CheckpointWorkspace(props) {
    tracking.values = []
    tracking.renderingRoot = true
    try {
      const view = Workspace(props)
      if (tracking.resume && tracking.values.length !== tracking.resume.length) throw unsupportedCheckpoint
      return view
    } finally {
      tracking.renderingRoot = false
    }
  }
  const canTrack = typeof Workspace === 'function' && !Workspace.prototype?.isReactComponent
  function call(id, input = {}) {
    if (!clicking || request) throw Error('Only one API per button click.')
    request = { kind: 'api', id, input }
  }
  return (raw) => {
    request = null
    const initial = !started
    started = true
    const event = JSON.parse(raw)
    const resuming = event?.type === 'resume'
    if (
      resuming &&
      (!initial || !canTrack || Object.keys(event).length !== 2 || !Object.hasOwn(event, 'checkpoint'))
    )
      throw unsupportedCheckpoint
    const saved = resuming ? decodeCheckpoint(event.checkpoint) : undefined
    if (saved) entries = saved.entries
    const frameState = { resume: saved?.root }
    tracking = frameState
    try {
      renderer.flushSyncFromReconciler(() => {
        if (event?.type === 'result') result = event.value
        else if (event && !resuming) {
          const handler = handlers.get(event.id + ':' + event.type)
          if (!handler) throw Error('Control changed.')
          const target = { value: event.value, checked: event.checked }
          clicking = event.type === 'onClick'
          editing = clicking || event.type === 'onChange'
          try {
            handler({ target, currentTarget: target })
          } finally {
            clicking = false
            editing = false
          }
        }
        renderer.updateContainerSync(
          React.createElement(
            recordContext.Provider,
            { value: access },
            React.createElement(canTrack ? CheckpointWorkspace : Workspace, { call, result }),
          ),
          container,
          null,
          null,
        )
      })
      for (let i = 0; queue.length; i++) {
        if (i > 50) throw Error('Update loop.')
        queue.shift()()
        renderer.flushSyncWork()
      }
      if (failure) throw failure
    } finally {
      tracking = undefined
    }
    unsupported ||= frameState.unsupported
    if (resuming && (unsupported || frameState.values?.length !== frameState.resume.length))
      throw unsupportedCheckpoint
    handlers.clear()
    const frame = JSON.stringify({
      tree: root.children.filter((c) => !c.hidden).map(serialize),
      request,
      ...(usesRecords && { usesRecords: true }),
    })
    if (unsupported || frame.length >= frameLimit) return frame
    const checkpoint = encodeCheckpoint(frameState.values, entries)
    if (!checkpoint) return frame
    const extra = ',"checkpoint":' + JSON.stringify(checkpoint)
    return frame.length + extra.length <= frameLimit ? frame.slice(0, -1) + extra + '}' : frame
  }
}
