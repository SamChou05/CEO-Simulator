import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { brief, briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const original = { goals: 'Ship the editor', constraints: 'Keep data local', conventions: 'Use TypeScript' }
const next = { goals: 'Support offline editing', constraints: 'No cloud', conventions: '' }
const empty = { goals: '', constraints: '', conventions: '' }

test('legacy brief updates retain the previous revision exactly and reject stale or partial writes', () => {
  const p = makeProject('Editor', '/fixture', 'main')
  p.brief = { ...original }
  assert.deepEqual(briefReceipt(p), { revision: 1, decisions: [] })
  assert.equal(updateBrief(p, { expectedRevision: 1, ...original }), false)
  assert.equal(p.briefRevision, undefined)
  assert.equal(updateBrief(p, { expectedRevision: 1, ...next, internal: 'private' }, 100), true)
  assert.deepEqual(p.brief, next)
  assert.deepEqual(brief(p), { ...next, decisions: [] })
  assert.equal(p.briefRevision, 2)
  assert.equal(p.briefUpdatedAt, 100)
  assert.equal(updateBrief(p, { expectedRevision: 2, ...next }, 150), false)
  const saved = structuredClone(p)
  for (const a of [
    { ...original },
    { expectedRevision: 1, ...original },
    { expectedRevision: '2', ...next },
    { expectedRevision: 2, goals: 'only' },
    { expectedRevision: 2, ...empty, constraints: null },
    { expectedRevision: 2, ...empty, conventions: ['ignored'] },
    { expectedRevision: 2, ...empty, goals: 'not\0valid' },
  ]) {
    assert.throws(() => updateBrief(p, a), /changed|as text/)
    assert.deepEqual(p, saved)
  }
  assert.ok(updateBrief(p, { expectedRevision: 2, ...empty }, 200))
  assert.deepEqual(brief(p), { ...empty, decisions: [] })
  assert.equal(p.briefRevision, 3)
  assert.deepEqual(
    p.briefHistory.map((entry) => [entry.revision, entry.brief, entry.at]),
    [
      [1, original, undefined],
      [2, next, 100],
    ],
  )
})

test('the brief receipt follows the ten active decisions actually included, excluding findings and history', () => {
  const p = makeProject('Editor', '/fixture', 'main')
  p.notes.push(
    { id: 'finding', text: 'private' },
    { id: 'withdrawn', decision: true, withdrawn: true, text: 'old' },
    { id: 'ambiguous', decision: true, text: 'first' },
    { id: 'ambiguous', text: 'second' },
    { id: 'broken', decision: true, revision: null, text: 'missing version' },
    { id: 'empty', decision: true, text: ' ' },
    ...Array.from({ length: 12 }, (_, i) => ({
      id: 'item' + i,
      decision: true,
      text: 'D' + i,
      revision: i ? i + 1 : undefined,
    })),
  )
  const sent = brief(p)
  const receipt = briefReceipt(p)
  assert.deepEqual(
    sent.decisions,
    Array.from({ length: 10 }, (_, i) => 'D' + i),
  )
  assert.deepEqual(
    receipt.decisions,
    Array.from({ length: 10 }, (_, i) => ({
      id: 'item' + i,
      revision: i + 1,
    })),
  )
})

test('save during turn startup uses the latest brief at dispatch, preserving that receipt on later edits', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Editor', '/fixture', 'main')
  seed.brief = original
  seed.workers.push({ id: 'ada', name: 'Ada', role: 'Engineer', codex: 'existing', chat: [] })
  seed.notes.push(
    { id: 'sdk', decision: true, text: 'Use built-in APIs', at: 5 },
    { id: 'broken', decision: true, text: 'Invalid decision', revision: 0, at: 4 },
  )
  store.save(seed)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const starts = []
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params)
      return { turn: { id: 'turn' } }
    }
    return {}
  }
  const gate = Promise.withResolvers()
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => gate.promise })
  c.bind = async () => {}
  const act = (type, data) => c.action({ type, project: seed.id, key: id(), ...data })
  await act('task', { worker: 'ada', title: 'Review offline support' })
  await flush()
  assert.equal(starts.length, 0)
  const write = { ...next, expectedRevision: 1, key: id() }
  await act('brief', write)
  await act('brief', write)
  await assert.rejects(act('brief', { ...original, expectedRevision: 1 }), /changed/)
  gate.resolve({ dirty: false })
  await flush()
  assert.equal(starts.length, 1)
  const context = JSON.stringify(starts[0].additionalContext)
  assert.match(context, /Support offline editing/)
  assert.match(context, /Use built-in APIs/)
  assert.doesNotMatch(context, /Ship the editor|Keep data local|briefHistory|Invalid decision/)
  await act('brief', { ...empty, expectedRevision: 2 })
  await act('note', { id: 'sdk', expectedRevision: 1, text: 'New SDK' })
  const [persisted] = store.load()
  const receipt = persisted.tasks[0].attempts[0].brief
  assert.deepEqual(receipt, { revision: 2, decisions: [{ id: 'sdk', revision: 1 }] })
  assert.deepEqual(persisted.briefHistory.find((row) => row.revision === receipt.revision).brief, next)
  assert.equal(persisted.notes[0].history[0].text, 'Use built-in APIs')
  assert.equal(persisted.briefRevision, 3)
  assert.deepEqual(persisted.brief, empty)
  assert.equal(starts.length, 1)
})
