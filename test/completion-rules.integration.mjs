// Installed Codex CLI, disposable Git checkout and SQLite, scripted loopback responses.
import assert from 'node:assert/strict'
import { once as emitted } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { completionEndpoints } from '../server/completion-address.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const title = 'Count shipment items'
const followUp = 'Calculate the required cartons'
const note = 'Each carton holds 12 items.'
const report = 'There are 127 items.'

// Use only the message that actually reached the second thread. The ID for
// relay_ack, the shipment count and the packing rule all come from its input.
function delivery(input, defer) {
  const user = input.filter((part) => part.role === 'user').flatMap((part) => part.content.map((c) => c.text))
  if (!defer) {
    const text = user.at(-1)
    const match = text.match(/^Relay message from Counter \(ID ([^)]+)\)/)
    assert.ok(match, 'Expected direct delivery from Counter')
    return { id: match[1], text }
  }
  assert.equal(user.at(-1), followUp)
  const group = activeMarker(input).groups.relayDeferred
  const updates = JSON.parse(providerGroup(user, 'relayDeferred', group))
  assert.equal(updates.length, 1)
  assert.equal(updates[0].from, 'Counter')
  return updates[0]
}

function shipping(t, root, c) {
  const file = join(root, '.git', 'shipment.sqlite')
  let db = new Store(file)
  t.after(() => db.close())
  db.save(makeProject('Fulfillment', root, 'main'))
  const starts = []
  function attach() {
    const relay = new Coordinator(db, c)
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') starts.push(params.threadId)
    })
    return relay
  }
  let relay = attach()
  const project = () => relay.projects[0]
  const act = (type, data) => relay.action({ type, project: project().id, key: id(), ...data })
  async function restart() {
    const offline = emitted(c, 'offline')
    c.close()
    await offline
    for (const event of ['ready', 'offline', 'accountChanged', 'event', 'request'])
      c.removeAllListeners(event)
    db.close()
    db = new Store(file)
    await c.connect()
    relay = attach()
  }
  return {
    act,
    project,
    starts,
    restart,
    snapshot: () => relay.snapshot().projects[0],
    stored: () => db.load()[0],
  }
}

for (const { defer, once, separate } of [
  { defer: false },
  { defer: true },
  { defer: false, once: true },
  { defer: true, once: true },
  { defer: false, once: true, separate: true },
]) {
  const timing = separate
    ? 'after explicit separate-delivery review'
    : defer
      ? 'on the next assignment'
      : 'in a dedicated turn'
  const kind = once ? 'one-time completion update' : 'completion rule'
  test(kind + ' reaches a second CLI thread ' + timing, { timeout: 20000 }, async (t) => {
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return report
      if (n === 2) {
        const { id, text } = delivery(input, defer)
        assert.ok(text.includes(title))
        const size = Number(text.match(/Each carton holds (\d+) items/)[1])
        const count = Number(text.match(/There are (\d+) items/)[1])
        return tool('relay_ack', { id, result: Math.ceil(count / size) + ' cartons' })
      }
      assert.equal(n, 3, 'Unexpected follow-up request')
      assert.deepEqual(JSON.parse(input.at(-1).output), { acted: true })
      return 'Carton count recorded.'
    })
    const { act, starts, project, stored, snapshot } = shipping(t, root, c)
    const p = project()
    const counter = await act('worker', { name: 'Counter', role: 'Inventory' })
    const packer = await act('worker', { name: 'Packer', role: 'Logistics' })
    const worker = (id) => p.workers.find((w) => w.id === id)
    const settings = (from, to) => ({
      from,
      to,
      note,
      defer,
      includeResult: true,
      endpoints: completionEndpoints(worker(from), worker(to)),
    })
    const connect = (from, to) => act('completionRule', { ...settings(from, to), expectedRule: null })
    const rule = once ? undefined : await connect(counter, packer)
    // A message-only turn should never trigger the reverse completion rule.
    if (!defer) await connect(packer, counter)
    assert.equal(requests.length, 0)
    const task = await act('task', {
      worker: counter,
      title,
      ...(once && {
        completionUpdate: { mode: 'once', ...settings(counter, packer), defer: defer || !!separate },
      }),
    })
    let reviewed
    if (defer || separate) {
      await until(() => p.tasks[0]?.status === 'completed', 'the original task to finish')
      assert.deepEqual(starts, [worker(counter).codex])
      assert.equal(requests.length, 1)
      assert.equal(p.messages[0].state, 'sent')
      assert.ok(!p.messages[0].attempt && !worker(packer).run)
      if (separate) {
        const [pending] = snapshot().messages
        assert.ok(pending.defer && pending.separateDeliveryVersion)
        reviewed = { key: id(), id: pending.id, expectedVersion: pending.separateDeliveryVersion }
        assert.equal(await act('deliverSeparately', reviewed), pending.id)
        assert.equal(await act('deliverSeparately', reviewed), pending.id)
      } else await act('task', { worker: packer, title: followUp })
    }
    await until(() => requests.length >= 3 && p.workers.every((w) => !w.run), 'the recipient to finish')
    const saved = stored()
    assert.deepEqual(saved.issues, [])
    assert.equal(saved.tasks.length, defer ? 2 : 1)
    assert.ok(saved.tasks.every((t) => t.status === 'completed' && t.attempts.length === 1))
    assert.equal(saved.messages.length, 1)
    const [m] = saved.messages
    if (separate) {
      assert.equal(m.id, reviewed.id)
      assert.ok(m.separateDeliveryAt >= m.at)
      assert.equal(m.attempts.length, 1)
      assert.equal(m.usageRoot, 'task:' + task)
    }
    const origin = once ? saved.tasks.find((t) => t.id === task).completionUpdate.id : rule
    assert.ok(origin && origin !== task && origin !== m.id)
    assert.equal(m.oneTime, once)
    assert.equal(saved.completionRules?.length ?? 0, Number(!once) + Number(!defer))
    assert.deepEqual([m.completionRule, m.task, m.from, m.to], [origin, task, counter, packer])
    assert.deepEqual([m.state, m.result, !!m.defer], ['acted', '11 cartons', defer])
    assert.ok(!m.createdByUser && !m.actedByUser && m.receivedAt && m.actedAt)
    const [attempt] = defer ? saved.tasks.find((t) => t.worker === packer).attempts : m.attempts
    assert.equal(m.attempt, attempt.id)
    assert.equal(attempt.status, 'completed')
    if (defer) assert.deepEqual(attempt.deferred, [m.id])
    assert.notEqual(worker(counter).codex, worker(packer).codex)
    assert.deepEqual(starts, [worker(counter).codex, worker(packer).codex])
    assert.equal(requests.length, 3)
  })
}

test(
  'a reviewed batch shares the report with only its designated CLI reviewer across restart',
  { timeout: 20000 },
  async (t) => {
    const titleNote = 'Check the manifest label.'
    const seen = []
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return 'Unrelated scale reading'
      if (n === 2) return report
      if (n === 3 || n === 5) {
        const full = n === 5
        const update = delivery(input, full)
        seen.push(update.id)
        assert.ok(update.text.includes(title))
        assert.ok(update.text.includes(full ? note : titleNote))
        assert.equal(update.text.includes(report), full)
        return tool('relay_ack', { id: update.id, result: full ? 'Count checked' : 'Label checked' })
      }
      assert.ok(n === 4 || n === 6, 'Unexpected reviewer request')
      assert.deepEqual(JSON.parse(input.at(-1).output), { acted: true })
      return 'Review recorded.'
    })
    const { act, starts, project, stored, restart } = shipping(t, root, c)
    const add = async (name) => {
      const key = await act('worker', { name, role: 'Shipping' })
      return project().workers.find((w) => w.id === key)
    }
    const counter = await add('Counter')
    const checker = await add('Checker')
    const packer = await add('Packer')
    const route = (to, full) => ({
      from: counter.id,
      to: to.id,
      endpoints: completionEndpoints(counter, to),
      expectedRule: null,
      titleContains: 'SHIPMENT',
      note: full ? note : titleNote,
      includeResult: full,
      defer: full,
    })
    const batch = { key: id(), rules: [route(checker, false), route(packer, true)] }
    const ids = await act('createCompletionRules', batch)
    await act('task', { worker: counter.id, title: 'Calibrate the scale' })
    await until(() => requests.length && !counter.run, 'the nonmatching task to finish')
    assert.equal(requests.length, 1)
    assert.deepEqual(project().messages, [])
    const task = await act('task', { worker: counter.id, title })
    const idle = () => project().workers.every((w) => !w.run)
    await until(() => requests.length >= 4 && idle(), 'the title-only review')
    const before = stored().messages
    assert.equal(before.length, 2)
    assert.equal(before.find((m) => m.to === checker.id).state, 'acted')
    assert.equal(before.find((m) => m.to === packer.id).state, 'sent')
    assert.equal(packer.codex, undefined)
    await restart()
    assert.deepEqual(await act('createCompletionRules', batch), ids)
    assert.deepEqual(project().messages, before)
    await act('task', { worker: packer.id, title: followUp })
    await until(() => requests.length >= 6 && idle(), 'the deferred review')
    const saved = stored()
    assert.deepEqual(saved.issues, [])
    assert.equal(requests.length, 6)
    assert.deepEqual(
      saved.completionRules.map((r) => r.id),
      ids,
    )
    assert.equal(saved.tasks.length, 3)
    assert.equal(saved.messages.length, 2)
    assert.equal(new Set(seen).size, 2)
    for (const [i, to] of [checker, packer].entries()) {
      const m = saved.messages.find((m) => m.id === seen[i])
      assert.deepEqual(
        [m.task, m.from, m.to, m.completionRule, m.state, !!m.defer],
        [task, counter.id, to.id, ids[i], 'acted', !!i],
      )
      assert.equal(m.result, i === 0 ? 'Label checked' : 'Count checked')
      assert.ok(m.receivedAt && m.actedAt && !m.actedByUser)
    }
    assert.deepEqual(saved.tasks.find((row) => row.worker === packer.id).attempts[0].deferred, [seen[1]])
    const threads = [counter, checker, packer].map((w) => saved.workers.find((row) => row.id === w.id).codex)
    assert.equal(new Set(threads).size, 3)
    assert.deepEqual(starts, [threads[0], ...threads])
    const first = JSON.stringify(requests.slice(2, 4))
    const second = JSON.stringify(requests.slice(4))
    assert.ok(!first.includes(report) && !first.includes(note) && !first.includes(seen[1]))
    assert.ok(!second.includes(titleNote) && !second.includes(seen[0]))
  },
)
