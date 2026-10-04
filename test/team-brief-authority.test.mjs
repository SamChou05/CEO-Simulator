import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Reports', '/fixture', 'main')
  seed.brief.goals = 'Verify amounts. '.repeat(128)
  seed.workers = ['Captain', 'Auditor'].map((name) => ({
    id: name,
    name,
    role: name,
    codex: name,
    lead: name === 'Captain',
    chat: [],
  }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method !== 'turn/start') return {}
      starts.push(params.additionalContext)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, peer] = p.workers
  // Capture the old dispatch layout on the exact same attempt and live roster.
  const context = c.context.bind(c)
  const controls = new Map()
  c.context = (project, worker, task, deferred, split) => {
    if (split) {
      const baseline = context(project, worker, task, deferred, true)
      controls.set(worker.run.key, turnEntries(project, worker, task, deferred, baseline))
    }
    return context(project, worker, task, deferred, split)
  }
  function inspect(worker, split = false) {
    const entries = starts.at(-1)
    assert.ok(entries, worker.name)
    const active = JSON.parse(entries.relayActive.value)
    assert.equal(active.attempt, worker.run.key)
    assert.equal(active.worker, worker.id)
    const original = controls.get(active.attempt)
    assert.equal(active.task, worker.run.task)
    assert.equal(!!active.groups.relayBrief, split, worker.name + ' on turn ' + starts.length)
    if (!split) assert.deepEqual(entries, original)
    else {
      const shared = groupText(entries, 'relayBrief')
      const body = groupText(entries).replace('Shared brief: use the current relayBrief group.', () => shared)
      assert.equal(body, groupText(original))
      const prior = JSON.parse(original.relayActive.value)
      const { relayBrief, ...groups } = active.groups
      assert.ok(relayBrief)
      assert.deepEqual({ ...active, groups: { ...groups, relayBody: prior.groups.relayBody } }, prior)
      assert.equal(groupText(entries, 'relayResults'), groupText(original, 'relayResults'))
    }
    return active
  }
  async function act(type, fields) {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  const assign = (w, fields) =>
    act('task', { worker: w.id, title: 'Audit ' + (p.tasks.length + 1), ...fields })
  async function finish(w) {
    w.run.output = 'Report ' + starts.length
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  async function collect(auto, { initial = false, child = false, review = false } = {}) {
    const parent = await assign(lead)
    assert.equal(inspect(lead, initial).delegate, true)
    if (auto) {
      c.agent(p, lead, 'relay_delegate', { to: peer.name, goal: 'Verify ' + parent })
      await flush()
    } else await assign(peer, { parent, expectedParentAttempt: lead.run.key })
    const helper = p.tasks.at(-1)
    assert.equal(helper.parent, parent)
    assert.equal(helper.delegatedByLead, auto)
    assert.equal(inspect(peer, child).delegate, false)
    await finish(lead)
    const task = p.tasks.find((row) => row.id === parent)
    assert.equal(task.status, 'waiting')
    await finish(peer)
    const marker = inspect(lead, review)
    assert.equal(marker.delegate, false)
    assert.equal(marker.task, parent)
    assert.deepEqual(task.attempts[1].delegatedReports, [
      { task: helper.id, worker: peer.id, attempt: helper.attempts[0].id },
    ])
    await finish(lead)
    assert.equal(task.status, 'completed')
  }
  return { act, assign, collect, finish, inspect, lead, peer, p, starts }
}

test('independent captain and worker assignments stay inline even with changing requests', async (t) => {
  const { assign, finish, inspect, lead, peer, starts } = fixture(t)
  for (const w of [lead, peer]) {
    for (let i = 0; i < 4; i++) {
      await assign(w, { context: 'Account ' + i })
      assert.equal(inspect(w).delegate, w === lead)
      await finish(w)
    }
  }
  assert.equal(starts.length, 8)
})

test('manual subtasks and their actual report reviews never activate medium grouping', async (t) => {
  const { collect, starts } = fixture(t)
  for (let i = 0; i < 3; i++) await collect(false)
  assert.equal(starts.length, 9)
})

test('automatic collection carries once into independent work, not into ordinary helper tasks', async (t) => {
  const { collect, assign, finish, inspect, lead, peer, starts } = fixture(t)
  await collect(true)
  await collect(true, { review: true })
  await collect(true, { initial: true, child: true, review: true })
  await assign(lead)
  assert.equal(inspect(lead, true).delegate, true)
  await finish(lead)
  for (const w of [lead, peer]) {
    await assign(w)
    assert.equal(inspect(w).delegate, w === lead)
    await finish(w)
  }
  assert.equal(starts.length, 12)
})

test('a lead transfer resets grouping for both previously active threads', async (t) => {
  const { collect, assign, finish, inspect, lead, peer, act } = fixture(t)
  await collect(true)
  await collect(true, { review: true })
  await collect(true, { initial: true, child: true, review: true })
  await act('editWorker', {
    id: peer.id,
    name: peer.name,
    role: peer.role,
    lead: true,
    expectedLeadId: lead.id,
  })
  for (const w of [lead, peer]) {
    await assign(w)
    const marker = inspect(w)
    assert.equal(marker.lead, w === peer)
    assert.equal(marker.delegate, w === peer)
    await finish(w)
  }
})

test('developer review and Send back never inherit a split from the previous collection', async (t) => {
  const { collect, act, assign, finish, inspect, lead, p, starts } = fixture(t)
  await collect(true)
  await collect(true, { review: true })
  const key = await assign(lead, { review: true })
  for (let n = 0; n < 3; n++) {
    assert.equal(inspect(lead).task, key)
    await finish(lead)
    const issue = p.issues.find((i) => !i.closed && i.task === key && i.kind === 'review')
    assert.ok(issue)
    await act(
      'resolve',
      n === 2
        ? { id: issue.id, answer: 'Accept result' }
        : { id: issue.id, revise: true, answer: 'Recheck total ' + n },
    )
  }
  assert.equal(p.tasks.at(-1).status, 'completed')
  assert.equal(starts.length, 9)
})
