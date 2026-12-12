import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { rankedDecisions } from '../src/attention/decisions.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function account(model, efforts) {
  return Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    models: [{ id: model, name: model, efforts }],
    accountDefault: model,
    turns: [],
    async rpc(method, params) {
      if (method === 'thread/start') return { thread: { id: id(), status: { type: 'idle' } } }
      if (method === 'turn/start') {
        this.turns.push(params)
        return { turn: { id: id() } }
      }
      return {}
    },
  })
}

test('Inbox agent override releases held work on its own account without changing defaults or a running turn', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Recovery', temporaryRepository(t), 'main')
  project.workers = ['Ari', 'Bo'].map((name, skin) => ({
    name,
    skin,
    id: name,
    role: 'Developer',
    chat: [],
    accountId: skin ? 'studio' : 'default',
  }))
  db.save({ ...project, effortPolicy: 'medium' })
  const primary = account('alpha', ['medium', 'high'])
  const studio = account('beta', ['high', 'xhigh'])
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: primary },
    { id: 'studio', name: 'Studio', client: studio },
  ])
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ dirty: false, branch: 'main' }),
  })
  const act = async (type, data) => {
    await c.action({ project: project.id, type, key: id(), ...data })
    await flush()
  }
  const [p] = c.projects
  await act('task', { worker: 'Ari', title: 'Active task' })
  const active = p.workers[0].run.turn
  await act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(p), workerModel: 'alpha' })
  const defaults = projectDefaults(p)
  await act('task', { worker: 'Bo', title: 'Held task' })
  const snapshot = c.snapshot()
  const [row] = rankedDecisions(snapshot.projects)
  assert.equal(row.issue.worker, 'Bo')
  assert.equal(row.issue.kind, 'effort')
  assert.equal(studio.turns.length, 0)
  const show = (panel) => page.evaluate((args) => window.show(args), [snapshot.projects[0], panel, snapshot])
  await show({ kind: 'issue', id: row.issue.id })
  assert.match(await page.locator('.rd-body').innerText(), /Studio · alpha/)
  await page.getByRole('button', { name: 'Edit agent' }).press('Enter')
  const [target] = await page.evaluate(() => window.events.splice(0))
  assert.deepEqual(target, { kind: 'worker', id: 'Bo' })
  await show(target)
  await page.locator('.rd-agent-options summary').press('Enter')
  const model = page.getByLabel('Model', { exact: true })
  assert.deepEqual(await model.locator('option').allTextContents(), ['Role default · alpha', 'beta'])
  await model.selectOption('beta')
  assert.match(await page.locator('.rd-body').innerText(), /Worker · high reasoning/)
  await page.getByRole('button', { name: 'Save changes' }).press('Enter')
  const [edit] = await page.evaluate(() => window.events)
  assert.equal(edit.type, 'editWorker')
  assert.equal(edit.data.id, 'Bo')
  assert.equal(edit.data.model, 'beta')
  assert.ok(!('accountId' in edit.data))
  await act(edit.type, edit.data)
  const [saved] = db.load()
  assert.deepEqual(projectDefaults(saved), defaults)
  assert.equal(saved.workers[1].accountId, 'studio')
  assert.equal(saved.workers[1].model, 'beta')
  assert.equal(p.workers[0].run.turn, active)
  assert.equal(primary.turns.length, 1)
  assert.equal(rankedDecisions(c.snapshot().projects).length, 0)
  assert.deepEqual(errors, [])
  assert.equal(studio.turns.length, 1, 'Clearing the hold via Edit agent must wake the queue')
  assert.equal(studio.turns[0].model, 'beta')
  assert.equal(studio.turns[0].effort, 'high')
  assert.equal(saved.tasks[1].status, 'working')
})
