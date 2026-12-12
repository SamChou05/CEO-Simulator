import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { brief, briefReceipt } from '../server/project-brief.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

const shared = 'Shared brief: '
const required = 'Required project decisions for this assignment: '
const field = (body, label) => JSON.parse(body.split(label)[1].split('\n')[0])
const bytes = (value) => Buffer.byteLength(JSON.stringify(value))

test('a 2,000-byte pin travels once while the preview, relay_team and both receipts stay complete', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Editor', '/fixture', 'main')
  seed.workers.push({ id: 'ada', name: 'Ada', role: 'Editor', codex: 'thread', chat: [] })
  const text = '🧪'.repeat(500)
  assert.equal(Buffer.byteLength(text), 2000)
  seed.notes = Array.from({ length: 12 }, (_, i) => ({
    id: 'd' + i,
    decision: true,
    text: i === 1 ? text : 'Rule ' + i,
    revision: i === 1 ? 2 : 1,
    at: 20 - i,
  }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const p = c.projects[0]
  const w = p.workers[0]
  const decisionRefs = [
    { id: 'd1', revision: 2 },
    { id: 'd11', revision: 1 },
  ]
  const preview = brief(p)
  const receipt = briefReceipt(p)
  await c.action({ type: 'task', project: p.id, key: id(), worker: w.id, title: 'Edit', decisionRefs })
  await flush()
  assert.equal(starts.length, 1)
  const wire = starts[0].additionalContext
  const body = groupText(wire)
  const sent = field(body, shared)
  const pins = field(body, required)

  // Re-encode the old full brief for the same RPC, including chunk headers and marker.
  const previous = body.replace(shared + JSON.stringify(sent), () => shared + JSON.stringify(preview))
  const encode = (instructions) => turnEntries(p, w, p.tasks[0], [], instructions)
  assert.deepEqual(encode(body), wire)
  const before = bytes(encode(previous))
  const after = bytes(wire)
  t.diagnostic('additionalContext UTF-8 bytes ' + JSON.stringify({ before, after, saved: before - after }))
  assert.ok(before - after >= 2000)
  assert.equal(body.split(text).length - 1, 1)
  assert.deepEqual(pins, [
    { ...decisionRefs[0], text },
    { ...decisionRefs[1], text: 'Rule 11' },
  ])
  assert.deepEqual(sent.decisions, ['Rule 0', ...preview.decisions.slice(2)])
  assert.deepEqual(
    preview.decisions,
    p.notes.slice(0, 10).map((n) => n.text),
  )
  assert.deepEqual(c.agent(p, w, 'relay_team', {}).brief, preview)
  const attempt = db.load()[0].tasks[0].attempts[0]
  assert.deepEqual(attempt.decisionRefs, decisionRefs)
  assert.deepEqual(attempt.brief, receipt)
  assert.deepEqual(
    attempt.brief.decisions,
    p.notes.slice(0, 10).map(({ id, revision }) => ({ id, revision })),
  )
})

test('preserve same-text decisions, local project identity and the full brief without an emitted pin', () => {
  const w = { id: 'lead', name: 'Lead', role: 'Editor', run: { key: 'attempt' } }
  const task = { id: 'task', worker: w.id, title: 'Edit', decisionRefs: [{ id: 'a', revision: 1 }] }
  for (const name of ['Alpha', 'Beta']) {
    const p = makeProject(name, '/fixture/' + name, 'main')
    p.workers.push(w)
    p.notes = ['a', 'b'].map((id) => ({ id, decision: true, text: name }))
    const body = turnContext(p, w, task, [])
    assert.deepEqual(field(body, shared).decisions, [name])
    assert.deepEqual(field(body, required), [{ id: 'a', revision: 1, text: name }])
    const unpinned = turnContext(p, w, { ...task, decisionRefs: [] }, [])
    assert.deepEqual(field(unpinned, shared), brief(p))
    assert.ok(!unpinned.includes(required))

    // A later revision with identical text cannot be covered by the old pin.
    p.notes[0].revision = 2
    assert.deepEqual(brief(p, field(body, required)), brief(p))
    p.notes[0].text = name + ' revised'
    const lead = { ...w, lead: true, run: { ...w.run, leadGrant: true } }
    const held = turnContext(
      p,
      lead,
      { ...task, attempts: [{ id: w.run.key, decisionRefs: task.decisionRefs }] },
      [],
    )
    assert.match(held, /Do not delegate again/)
    assert.ok(!held.includes(required))
    assert.deepEqual(field(held, shared).decisions, [name + ' revised', name])
  }
})
