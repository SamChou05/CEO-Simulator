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
function encodeCheckpoint(values) {
  if (!values?.length) return
  const seen = new Set()
  const parts = []
  let size = 0
  function append(part) {
    size += part.length
    if (size > checkpointLimit) throw unsupportedCheckpoint
    parts.push(part)
  }
  function quoted(text) {
    if (text.length > checkpointLimit - size) throw unsupportedCheckpoint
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
        length > (checkpointLimit - size) / 2 ||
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
    write(values, 0)
    return parts.join('')
  } catch {
    return undefined
  }
}

function decodeCheckpoint(raw) {
  if (typeof raw !== 'string' || raw.length > checkpointLimit) throw unsupportedCheckpoint
  const values = JSON.parse(raw)
  if (!Array.isArray(values) || !encodeCheckpoint(values)) throw unsupportedCheckpoint
  return values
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
    result = null,
    started = false,
    unsupported = false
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
    const frameState = { resume: resuming ? decodeCheckpoint(event.checkpoint) : undefined }
    tracking = frameState
    try {
      renderer.flushSyncFromReconciler(() => {
        if (event?.type === 'result') result = event.value
        else if (event && !resuming) {
          const handler = handlers.get(event.id + ':' + event.type)
          if (!handler) throw Error('Control changed.')
          const target = { value: event.value, checked: event.checked }
          clicking = event.type === 'onClick'
          try {
            handler({ target, currentTarget: target })
          } finally {
            clicking = false
          }
        }
        renderer.updateContainerSync(
          React.createElement(canTrack ? CheckpointWorkspace : Workspace, { call, result }),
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
    const frame = JSON.stringify({ tree: root.children.filter((c) => !c.hidden).map(serialize), request })
    if (unsupported || frame.length >= frameLimit) return frame
    const checkpoint = encodeCheckpoint(frameState.values)
    if (!checkpoint) return frame
    const extra = ',"checkpoint":' + JSON.stringify(checkpoint)
    return frame.length + extra.length <= frameLimit ? frame.slice(0, -1) + extra + '}' : frame
  }
}
