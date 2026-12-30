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
export { React }
export function start(Workspace) {
  let request = null,
    clicking = false,
    result = null
  function call(id, input = {}) {
    if (!clicking || request) throw Error('Only one API per button click.')
    request = { kind: 'api', id, input }
  }
  return (raw) => {
    request = null
    const event = JSON.parse(raw)
    renderer.flushSyncFromReconciler(() => {
      if (event?.type === 'result') result = event.value
      else if (event) {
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
      renderer.updateContainerSync(React.createElement(Workspace, { call, result }), container, null, null)
    })
    for (let i = 0; queue.length; i++) {
      if (i > 50) throw Error('Update loop.')
      queue.shift()()
      renderer.flushSyncWork()
    }
    if (failure) throw failure
    handlers.clear()
    return JSON.stringify({ tree: root.children.filter((c) => !c.hidden).map(serialize), request })
  }
}
