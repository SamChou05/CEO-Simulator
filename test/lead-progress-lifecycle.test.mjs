import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('lead reports follow scheduler links, cancellation and the confirmed review turn', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Garden', '/fixture', 'main')
  project.workers = ['Ari', 'Bea', 'Cal'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
    codex: name,
    lead: name === 'Ari',
    queuePaused: name === 'Cal',
  }))
  db.save(project)
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  const starts = []
  let confirm
  client.rpc = async (method, { threadId }) => {
    assert.equal(method, 'turn/start')
    const review = threadId === 'Ari' && starts.length > 0
    starts.push(threadId)
    if (review)
      await new Promise((resolve) => {
        confirm = resolve
      })
    return { turn: { id: id() } }
  }
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [lead, api, docs] = p.workers
  async function act(type, data) {
    const value = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return value
  }
  async function finish(w) {
    w.run.output = 'Finished ' + w.name
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const parent = await act('task', { worker: lead.id, title: 'Ship updates', files: 'release.md' })
  const show = async () => {
    await page.evaluate((args) => window.show(args), [c.snapshot().projects[0], { kind: 'task', id: parent }])
    return page.locator('.rd-lead-progress summary').innerText()
  }
  const manual = (title) =>
    act('task', { worker: docs.id, title, parent, expectedParentAttempt: lead.run.key })
  await c.agent(p, lead, 'relay_delegate', { to: api.name, goal: 'Build service', files: 'api.ts' })
  const first = await manual('Draft notes')
  assert.doesNotMatch(await show(), /review turn|reports ready|waiting for/i)
  await finish(lead)
  assert.ok(p.events.some((e) => e.ref === parent && e.text === 'Waiting for 2 subtasks'))
  assert.match(await show(), /Waiting for 2 reports/)
  await act('cancel', { id: first })
  assert.match(await show(), /Waiting for 1 report/)
  await act('pauseWorker', { worker: lead.id, paused: true, expectedRevision: 0 })
  await finish(api)
  assert.match(await show(), /Reports ready/)
  assert.deepEqual(starts, ['Ari', 'Bea'])
  await act('pauseWorker', { worker: lead.id, paused: false, expectedRevision: 1 })
  assert.doesNotMatch(await show(), /review turn in progress/i)
  confirm()
  await flush()
  assert.match(await show(), /Review turn in progress/)
  await manual('Late follow-up')
  assert.match(await show(), /outside this turn/)
  await finish(lead)
  assert.ok(p.events.some((e) => e.ref === parent && e.text === 'Waiting for a report from Cal'))
  assert.match(await show(), /Waiting for 1 report/)
  assert.deepEqual(starts, ['Ari', 'Bea', 'Ari'])
  assert.deepEqual(errors, [])
})
