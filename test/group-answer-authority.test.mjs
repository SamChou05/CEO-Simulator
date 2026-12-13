import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { answerScope, decisionGroups, groupAnswer } from '../src/attention/decisions.mjs'

async function fixture(t, taskless = false) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Review', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, codex: id, name: id, chat: [] }))
  store.save(seed)
  const answers = []
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (key) => answers.push(key),
    async rpc(method, params) {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    },
  })
  const boot = () => new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  const c = boot()
  c.bind = async () => {}
  const [p] = c.projects
  for (const w of p.workers) {
    const work = taskless
      ? { type: 'message', to: w.id, kind: 'message', text: 'Review ' + w.name }
      : { type: 'task', worker: w.id, title: 'Review ' + w.name }
    await c.action({ key: id(), project: p.id, ...work })
    await flush()
    client.emit('request', {
      id: w.id,
      method: 'item/tool/call',
      params: {
        threadId: w.codex,
        turnId: w.run.turn,
        tool: 'relay_decide',
        callId: id(),
        arguments: { question: 'Which API version?', reason: 'Compatibility' },
      },
    })
  }
  const [group] = decisionGroups(c.snapshot().projects)
  const ids = ['A', 'B'].map((worker) => group.issues.find((i) => i.worker === worker).id)
  const reply = groupAnswer(group, answerScope(group), ids, 'Use v2')
  assert.equal(reply.expectedAnswerVersions.length, 3)
  const request = { type: 'resolveGroup', project: p.id, key: id(), ...reply }
  return { c, p, store, boot, answers, starts, request }
}

const collisions = [
  ['permission', 'issues', { kind: 'permission', permissions: {} }],
  ['closed question', 'issues', { closed: 'Previously answered' }],
  ['archived worker', 'workers', { archived: true }],
  ['conflicting task', 'tasks', { title: 'Other assignment' }],
]

for (const [label, field, changes] of collisions) {
  for (const order of ['after', 'before']) {
    test(`group reply sends nothing for a duplicate ${label} ${order} the reviewed row`, async (t) => {
      const { c, p, store, answers, starts, request } = await fixture(t)
      const persisted = store.load()
      const writes = () => store.db.prepare('SELECT total_changes() AS n').get().n
      const prior = writes()
      const pump = t.mock.method(c, 'pump')
      // B is the second selected recipient. C influenced the review but was deselected.
      for (const worker of ['B', 'C']) {
        const original = p[field].find((row) => (field === 'workers' ? row.id : row.worker) === worker)
        const duplicate = { ...original, ...changes }
        if (order === 'after') p[field].push(duplicate)
        else p[field].unshift(duplicate)
        const before = structuredClone(p)
        await assert.rejects(c.action(request), /questions changed/)
        await flush()
        assert.deepEqual(answers, [])
        assert.equal(pump.mock.callCount(), 0)
        assert.equal(writes(), prior)
        assert.deepEqual(starts, ['A', 'B', 'C'])
        assert.deepEqual(p, before)
        assert.deepEqual(store.load(), persisted)
        p[field].splice(p[field].indexOf(duplicate), 1)
      }
    })
  }
}

test('the accepted group receipt replays after a collision and restart without another reply', async (t) => {
  const { c, p, store, boot, answers, request } = await fixture(t)
  const expected = { resolved: request.ids, remaining: [] }
  assert.deepEqual(await c.action(request), expected)
  p.issues.push({ ...p.issues.find((i) => i.worker === 'B'), kind: 'permission' })
  store.save(p)
  assert.deepEqual(await c.action(request), expected)
  assert.deepEqual(await boot().action(request), expected)
  assert.deepEqual(answers, ['A', 'B'])
  const [saved] = store.load()
  assert.equal(saved.notes.length, 1)
  assert.deepEqual(
    saved.notes[0].sources.map((s) => s.issue),
    request.ids,
  )
})

test('legacy tool questions without assignments still require unique selected IDs', async (t) => {
  const { c, p, answers, request } = await fixture(t, true)
  delete request.expectedAnswerVersions
  assert.ok(p.issues.every((i) => i.task == null))
  p.issues.push({ ...p.issues.find((i) => i.worker === 'B'), closed: 'Older answer' })
  await assert.rejects(c.action(request), /questions changed/)
  assert.deepEqual(answers, [])
  p.issues.pop()
  assert.deepEqual(await c.action(request), { resolved: request.ids, remaining: [] })
  assert.deepEqual(answers, ['A', 'B'])
})
