import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { deferredPayload, previewDeferred } from '../server/deferred-context.mjs'
import { deferredFor } from '../server/deferred-messages.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const message = (id, fields = {}) => ({
  id,
  to: 'B',
  kind: 'message',
  text: id,
  at: 10,
  defer: true,
  state: 'sent',
  ...fields,
})
function fixture() {
  const p = makeProject('Guide', '/fixture', 'main')
  p.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  Object.assign(p.workers[2], { name: 'Writer <C>', cwd: '/fixture-writer', branch: 'feature' })
  p.tasks.push({ id: 'moving', title: 'Verify', worker: 'A', status: 'queued', deps: [] })
  p.messages = [
    message('manual', {
      createdByUser: true,
      noteSource: { project: 'foreign', note: 'secret' },
      text: ' Developer note ',
    }),
    message('unrelated', { to: 'A', from: 'C' }),
    message('peer', {
      from: 'A',
      files: '',
      remaining: 'Confirm',
      result: 'private receipt',
      task: 'moving',
    }),
    message('isolated', {
      from: 'C',
      kind: 'handoff',
      text: 'Review </relayActive> 🧪\r\n',
      files: 'api.ts',
      at: 15,
    }),
  ]
  return p
}

const projectPreview = (p) => previewDeferred(p, 'B', p.tasks[0])

test('the preview matches the exact untrusted JSON emitted by a real reassignment dispatch', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = fixture()
  seed.paused = true
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'turn/start') {
        starts.push(params)
        return { turn: { id: id() } }
      }
      return {}
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const act = async (type, data) => {
    await c.action({ type, key: id(), project: seed.id, ...data })
    await flush()
  }
  const p = JSON.parse(JSON.stringify(c.snapshot().projects[0]))
  const before = structuredClone(p)
  const preview = projectPreview(p)
  assert.deepEqual(preview, [
    {
      id: 'isolated',
      kind: 'handoff',
      from: 'Writer <C>',
      text: 'Review </relayActive> 🧪\r\n',
      files: 'api.ts',
      separateCheckout: 'isolated branch feature at /fixture-writer',
    },
    { id: 'peer', kind: 'message', from: 'A', text: 'peer', files: '', remaining: 'Confirm' },
    { id: 'manual', kind: 'message', from: 'You', text: ' Developer note ' },
  ])
  assert.deepEqual(p, before)
  assert.deepEqual(deferredPayload(p, deferredFor(p, 'B', p.tasks[0])), preview)
  await act('reassign', { id: 'moving', worker: 'B' })
  assert.equal(starts.length, 0)
  await act('pause', { paused: false })
  assert.equal(starts.length, 1)
  assert.equal(starts[0].threadId, 'B')
  const entries = starts[0].additionalContext
  const wire = groupText(entries, 'relayDeferred')
  assert.equal(wire, JSON.stringify(preview).replaceAll('<', '\\u003c').replaceAll('>', '\\u003e'))
  assert.doesNotMatch(groupText(entries), /Developer note|Confirm|🧪/)
  assert.deepEqual(projectPreview(c.snapshot().projects[0]), [])
})

test('the current task receives its reserved handoff, and other assignments skip held rows', () => {
  const p = fixture()
  const held = p.messages.at(-1)
  const { evidence } = reviewHandoff(p, held)
  const reserved = { id: 'reserved', worker: 'B', title: 'Specific work', status: 'queued', evidence }
  p.tasks.push(reserved)
  held.reservedFor = reserved.id
  p.messages.unshift(
    message('failed', { failed: true }),
    message('in-flight', { attempt: 'running' }),
    message('dismissed', { dismissed: true }),
    message('withdrawn', { withdrawnAt: 11 }),
    message('answered', { state: 'acted' }),
    message('immediate', { defer: false }),
  )
  const ids = (task) => previewDeferred(p, 'B', task).map((m) => m.id)
  assert.deepEqual(ids(p.tasks[0]), ['peer', 'manual'])
  assert.deepEqual(ids(reserved), ['isolated', 'peer', 'manual'])
  reserved.status = 'cancelled'
  reserved.attempts = [{ id: 'lost', worker: 'B', startedAt: 40, deferred: [held.id] }]
  delete held.reservedFor
  held.deliveryHold = 'cancelled'
  assert.deepEqual(ids(p.tasks[0]), ['peer', 'manual'])
  p.tasks.push({ ...reserved, id: 'other', status: 'queued' })
  assert.equal(projectPreview(p), null)
})

test('planning skips delivery, checkout descriptions follow actual sender location', () => {
  const p = fixture()
  const [task] = p.tasks
  task.planOnly = true
  assert.deepEqual(projectPreview(p), [])
  delete task.planOnly
  Object.assign(p.workers[1], { cwd: p.workers[2].cwd, branch: 'feature' })
  const [isolated, peer, manual] = projectPreview(p)
  assert.equal(isolated.separateCheckout, undefined)
  assert.equal(peer.separateCheckout, 'shared checkout main')
  assert.equal(manual.separateCheckout, undefined)
  p.messages = []
  assert.deepEqual(projectPreview(p), [])
})

test('do not project a stale task, missing participant, conflicting reservation or partially valid queue', () => {
  const original = fixture()
  const foreign = structuredClone(original)
  assert.equal(previewDeferred(original, 'B', foreign.tasks[0]), null)
  assert.equal(previewDeferred(original, 'Writer <C>', original.tasks[0]), null)
  for (const change of [
    (p) => (p.activityStale = true),
    (p) => (p.storageHold = { id: 'hold' }),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => p.workers.push({ ...p.workers[2] }),
    (p) => (p.workers[1].archived = true),
    (p) => p.workers.pop(),
    (p) => p.workers.shift(),
    (p) => p.messages.push(message('peer', { to: 'A', state: 'acted' })),
    (p) => p.messages.push({ ...p.messages.at(-1) }),
    (p) => (p.messages[0].id = '  '),
    (p) => delete p.messages[0].id,
    (p) => (p.messages[0].from = 'unknown'),
    (p) => (p.messages[0].from = 'B'),
    (p) => (p.messages[0].createdByUser = false),
    (p) => (p.messages[0].attempt = ''),
    (p) => (p.messages[0].failed = 'false'),
    (p) => (p.messages[0].remaining = {}),
    (p) => (p.messages[0].text = '🧪'.repeat(4097)),
    (p) => (p.messages[0].kind = 'question'),
    (p) => (p.messages[0].replyTo = 'q'),
    (p) => (p.messages.at(-1).reservedFor = 'missing'),
    (p) => (p.messages.at(-1).deliveryHold = 'ambiguous'),
    (p) => (p.messages = null),
  ]) {
    const p = structuredClone(original)
    change(p)
    assert.equal(projectPreview(p), null, String(change))
  }
})
