import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { groupText } from './helpers/context-groups.mjs'

// The first start loses its acknowledgement. Both attempts list the message,
// but only the second can supply a receipt. A later move changes task.worker.
async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Reports', '/fixture', 'main')
  seed.workers = ['A', 'B', 'C'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Reviewer',
    codex: name,
    chat: [],
  }))
  db.save(seed)
  const starts = []
  function boot() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') {
        starts.push(params)
        if (starts.length === 1) throw new Error('Start not confirmed')
        return { turn: { id: 'confirmed' } }
      }
      assert.notEqual(method, 'turn/steer')
      return {}
    }
    const relay = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    relay.bind = async () => {}
    return relay
  }
  let relay = boot()
  const act = async (type, data) => {
    const result = await relay.action({ type, project: seed.id, key: id(), ...data })
    await flush()
    return result
  }
  const note = await act('message', { to: 'B', defer: true, kind: 'message', text: 'Keep both tax codes.' })
  const task = await act('task', { worker: 'B', title: 'Verify totals' })
  relay = boot()
  const [p] = relay.projects
  const review = p.issues.find((i) => i.kind === 'delivery' && i.message === note)
  await act('resume', { id: task })
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['B'],
  )
  await act('resolve', { id: review.id, answer: 'Resume' })
  await relay.finish(p, p.workers[1], { id: 'confirmed', status: 'interrupted' })
  await act('pause', { paused: true })
  await act('reassign', { id: task, worker: 'C' })
  const snapshot = boot().snapshot()
  const [saved] = snapshot.projects
  const [row] = saved.tasks
  assert.equal(row.worker, 'C')
  assert.deepEqual(
    starts.map((s) => s.threadId),
    ['B', 'B'],
  )
  for (const sent of starts)
    assert.deepEqual(
      JSON.parse(groupText(sent.additionalContext, 'relayDeferred')).map((m) => m.id),
      [note],
    )
  assert.deepEqual(
    row.attempts.map((a) => a.deferred),
    [[note], [note]],
  )
  assert.equal(saved.messages[0].attempt, row.attempts[1].id)
  return { snapshot, note, task }
}

test('a received deferred message opens only the verified task after retry, restart and reassignment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { snapshot, note, task } = await fixture(t)
  const link = page.getByRole('button', { name: 'Delivered with Verify totals', exact: true })
  async function show(change) {
    const view = structuredClone(snapshot)
    const [p] = view.projects
    const [row] = p.tasks
    change?.(p, row, p.messages[0], row.attempts[1])
    await page.evaluate((args) => window.show(args), [p, { kind: 'message', id: note }, view])
  }
  await show()
  await link.click()
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'task', id: task }])
  for (const change of [
    (p, row, m, a) => {
      delete a.id
      delete m.attempt
    },
    (p, row, m) => (m.attempt = row.attempts[0].id),
    (p, row, m, a) => delete a.turn,
    (p, row, m, a) => (a.worker = 'C'),
    (p, row, m, a) => a.deferred.push(m.id),
    (p, row, m, a) => p.tasks.push({ ...row, id: 'other', attempts: [a] }),
    (p, row) => p.tasks.push({ ...row, attempts: [] }),
    (p, row, m, a) => p.messages.push({ ...m, id: 'other', attempts: [a] }),
    (p, row, m) => p.messages.push({ ...m, to: 'C' }),
  ]) {
    await show(change)
    assert.equal(await link.count(), 0, String(change))
    assert.equal(await page.getByRole('button', { name: /^Delivered with / }).count(), 0)
  }
  const legacy = structuredClone(snapshot)
  const [project] = legacy.projects
  const [message] = project.messages
  message.id = 'bad id'
  message.state = 'sent'
  delete message.attempt
  delete message.receivedAt
  await page.evaluate((args) => window.show(args), [project, { kind: 'message', id: message.id }, legacy])
  assert.ok(await page.getByText(/invalid ID/).isVisible())
  assert.equal(await page.getByText(message.text).count(), 0)
  assert.equal(await page.getByText('Dismiss delivery').count(), 0)
  message.id = note
  message.withdrawnAt = message.at + 1
  await page.evaluate((args) => window.show(args), [project, { kind: 'message', id: note }, legacy])
  assert.ok(await page.getByText(/withdrawn before delivery/).isVisible())
  assert.equal(await page.getByText('Dismiss delivery').count(), 0)
  await show()
  assert.equal(await link.count(), 1)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
