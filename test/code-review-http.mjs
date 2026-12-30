// An unborn checkout and a historical attempt exercise the real reader without creating any commits.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject, Store } from '../server/store.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const base = '1'.repeat(40),
  recorded = 'a'.repeat(40)
const source = 'Implement orchard API',
  goal = 'Exercise the orchard API'

function seed(relay) {
  const root = join(relay.home, 'Orchard')
  execFileSync('git', ['init', '--quiet', '--template=', '-b', 'trunk', root], { env: relay.env })
  const p = makeProject('Orchard', root, 'trunk')
  p.workers = ['Builder', 'QA'].map((name, skin) => ({ id: name, name, role: name, skin, chat: [] }))
  const at = Date.now() - 90000
  const common = { at, context: '', files: '', expected: 'Verify locally' }
  const observed = (revision) => ({ branch: 'feature/recorded', revision, dirty: false })
  const attempt = {
    id: 'delivery-run',
    worker: 'Builder',
    turn: 'seed',
    status: 'completed',
    cwd: root,
    shared: true,
    startedAt: at,
    endedAt: at + 1000,
    before: observed(base),
    after: observed(recorded),
  }
  p.tasks = [
    {
      ...common,
      id: 'delivery',
      worker: 'Builder',
      title: source,
      status: 'completed',
      deps: [],
      attempts: [attempt],
    },
    {
      ...common,
      id: 'exercise',
      worker: 'QA',
      title: goal,
      status: 'waiting',
      deps: ['delivery'],
      codeDeps: ['delivery'],
      waitReason: 'The target checkout needs the recorded API commit.',
    },
  ]
  const db = new Store(relay.db)
  try {
    db.save(p)
  } finally {
    db.close()
  }
  return p
}

test('both task inspection links reach the local reader without writing or releasing QA', async (t) => {
  const relay = relayServer('code-review-http')
  let browser, db
  t.after(() => relay.cleanup(browser, db))
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (error.message.includes("Executable doesn't exist"))
      return t.skip('Install Chromium for the HTTP review test')
    throw error
  }
  const project = seed(relay)
  const url = await relay.start()
  // data_version also detects redundant saves or a persisted action key.
  db = new DatabaseSync(relay.db, { readOnly: true })
  const version = () => db.prepare('PRAGMA data_version').get().data_version
  const initial = await relay.state()
  assert.equal(initial.online, false)
  // The first state read initializes local desk tables. Measure every
  // write from here through navigation, both inspections and the refresh.
  const before = version()
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 }, reducedMotion: 'reduce' })
  page.setDefaultTimeout(8000)
  const errors = [],
    requests = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route(
    (u) => u.protocol.startsWith('http') && u.origin !== url,
    (route) => route.abort(),
  )
  page.on('request', (req) => {
    if (req.url() === url + '/api/state') requests.push('state')
    if (req.url() !== url + '/api/action') return
    const { type, project, task, view, worker, base, target } = req.postDataJSON()
    if (type === 'changes') requests.push([type, project, worker, base, target])
    else if (type !== 'history') requests.push([type, project, task, view])
  })
  const dialog = (name) => page.getByRole('dialog', { name, exact: true })
  const details = dialog('Task details'),
    consumer = dialog('Code prerequisites'),
    producer = dialog('Code destinations')
  const button = (scope, name) => scope.getByRole('button', { name, exact: true })
  const inspect = async (scope) => {
    await scope.getByText('Unverifiable', { exact: true }).waitFor()
    await scope.locator('.cr-target').getByText(project.cwd, { exact: true }).waitFor()
    const record = scope.locator('.cr-recorded')
    await record.locator('summary').click()
    for (const text of [base, recorded, 'feature/recorded'])
      await record.getByText(text, { exact: true }).waitFor()
    await button(record, 'Copy recorded commit ' + recorded.slice(0, 12)).waitFor()
  }
  await page.goto(url)
  await page.getByRole('heading', { name: project.name, exact: true }).waitFor()
  await button(page.getByRole('navigation'), 'Tasks').click()
  await page.getByRole('main').getByRole('button').filter({ hasText: goal }).click()
  await button(details, 'Recheck code').waitFor()
  requests.length = 0
  await button(details, 'Inspect code prerequisites').click()
  await inspect(consumer)
  await button(consumer, 'Compare recorded commits').click()
  const changes = dialog('Git changes')
  await changes.getByText('Couldn’t read this checkout', { exact: true }).waitFor()
  await button(changes, 'Back').click()
  await consumer.getByText(recorded, { exact: true }).waitFor()
  await consumer.locator('.cr-task').filter({ hasText: source }).click()
  await page.setViewportSize({ width: 375, height: 780 })
  await button(details, 'Inspect code destinations').click()
  await inspect(producer)
  assert.ok(await producer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button(producer, 'Refresh inspection').click()
  await producer.locator('.cr-task').filter({ hasText: goal }).click()
  await button(details, 'Recheck code').waitFor()
  assert.deepEqual(requests, [
    ['reviewIntegration', project.id, 'exercise', 'requirements'],
    ['changes', project.id, '', base, recorded],
    ['reviewIntegration', project.id, 'delivery', 'targets'],
    ['reviewIntegration', project.id, 'delivery', 'targets'],
  ])
  const after = await relay.state()
  assert.deepEqual(after.projects[0].tasks, initial.projects[0].tasks)
  assert.equal(after.projects[0].tasks.find((t) => t.id === 'exercise').status, 'waiting')
  assert.ok(after.projects[0].workers.every((w) => !w.run))
  assert.equal(version(), before)
  assert.deepEqual(errors, [])
})
