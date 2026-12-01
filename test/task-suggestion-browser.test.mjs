import assert from 'node:assert/strict'
import test from 'node:test'
import { missionVersion } from '../server/missions/authority.mjs'
import { detailsPage } from './helpers/details-page.mjs'

async function setup(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const settings = { model: 'Atlas', effort: 'medium' }
  const catalog = {
    provider: 'codex',
    online: true,
    signedIn: true,
    defaultModel: 'Atlas',
    models: [{ id: 'Atlas', name: 'Atlas', efforts: ['medium'] }],
  }
  const workers = ['lead', 'local', 'remote'].map((id, skin) => ({
    id,
    skin,
    nextSettings: settings,
    name: skin ? 'Sky' : 'June',
    lead: !skin,
    receiveDelegation: false,
    role: skin ? 'Independent reviewer' : 'Coordinator',
    accountId: id === 'remote' ? 'work' : 'default',
    chat: [],
  }))
  const task = {
    id: 'receipts',
    title: 'Audit checkout receipts',
    worker: 'remote',
    at: 1,
    deps: [],
    context: '',
    expected: '',
    result: 'Private report',
    status: 'completed',
    attempts: [
      {
        id: 'done',
        accountId: 'work',
        turn: 'native',
        worker: 'remote',
        startedAt: 2,
        endedAt: 3,
        status: 'completed',
        cwd: '/shop',
      },
    ],
  }
  const order = ['default', 'work'].map((id) => ({ id, name: 'Team' }))
  const p = {
    id: 'shop',
    cwd: '/shop',
    branch: 'main',
    name: 'Shop',
    ...settings,
    workers,
    tasks: [task],
    notes: [],
    messages: [],
    issues: [],
    events: [],
    accountRecommendations: { revision: 1, order },
    usage: {
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      limits: { concurrent: 2 },
      waits: [],
    },
  }
  const snapshot = { ...catalog, accounts: order.map((a) => ({ ...a, ...catalog })), projects: [p] }
  async function show() {
    for (const w of workers) w.missionVersion = missionVersion(p, w, snapshot)
    await page.evaluate((s) => window.show([s.projects[0], { kind: 'task' }, s]), snapshot)
  }
  await show()
  const picker = page.getByRole('combobox', { name: 'Assign to' })
  const goal = page.locator('[name=title]')
  const match = page.getByRole('region', { name: 'Agent match' })
  const events = () => page.evaluate(() => window.events)
  return { page, snapshot, p, workers, task, show, picker, goal, match, events }
}

test('a completed task breaks a role tie, naming the exact agent and account before keyboard selection', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, workers, picker, goal, match, events } = ui
  await page.setViewportSize({ width: 1200, height: 820 })
  await goal.fill('Review checkout')
  await match.waitFor()
  assert.match(await match.innerText(), /Suggested · Sky · remote/)
  assert.match(await match.innerText(), /Independent reviewer · Idle queue/)
  assert.match(await match.innerText(), /Codex · Team #1 → Codex · Team #2/)
  assert.match(await match.innerText(), /Completed · Audit checkout receipts/)
  assert.doesNotMatch(await match.innerText(), /Private report/)
  assert.equal(await match.locator('mark').innerText(), 'checkout')
  assert.equal(await picker.inputValue(), 'lead')
  await page.locator('[name=context]').fill('Keep the draft')
  for (const width of [1200, 320]) {
    await page.setViewportSize({ width, height: 700 })
    await match.scrollIntoViewIfNeeded()
    assert.ok(await match.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  }
  await match.getByRole('button', { name: 'Choose Sky · remote · Codex · Team #2' }).press('Enter')
  assert.equal(await picker.inputValue(), 'remote')
  assert.ok(await picker.evaluate((el) => document.activeElement === el))
  assert.match(await match.innerText(), /Selected · Sky · remote/)
  assert.equal(await page.locator('[name=context]').inputValue(), 'Keep the draft')
  await goal.fill('Review billing')
  assert.match(await match.innerText(), /Suggested · Sky · local/)
  assert.equal(await picker.inputValue(), 'remote')
  assert.deepEqual(await events(), [])
  await page.getByRole('button', { name: 'Assign task', exact: true }).click()
  const [sent] = await events()
  assert.equal(sent.type, 'task')
  assert.equal(sent.data.worker, 'remote')
  assert.equal(sent.data.expectedTaskOwner, workers[2].missionVersion)
  assert.equal(sent.data.title, 'Review billing')
  assert.equal(sent.data.context, 'Keep the draft')
})

test('queue, account, checkout and evidence changes withdraw advice without silently choosing a replacement', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { page, snapshot, p, workers, task, show, picker, goal, match, events } = ui
  const [, local, remote] = workers
  await goal.fill('Review checkout')
  const prior = async () => {
    await show()
    assert.match(await match.innerText(), /Sky · remote/)
    assert.equal(await picker.inputValue(), 'lead')
  }
  const fallback = async () => {
    await show()
    assert.match(await match.innerText(), /Codex · Team(?: #1)? · Idle queue/)
    assert.doesNotMatch(await match.innerText(), /Sky · remote/)
    assert.doesNotMatch(await match.innerText(), /Completed/)
    assert.equal(await picker.inputValue(), 'lead')
  }
  await prior()
  // Replacing the focused choice while Space is down must not pick the
  // next available agent when the key comes up.
  await match.getByRole('button').focus()
  await page.keyboard.down('Space')
  remote.queuePaused = true
  await fallback()
  await page.keyboard.up('Space')
  assert.equal(await picker.inputValue(), 'lead')
  remote.queuePaused = false
  await prior()
  for (const [obj, key, value] of [
    [remote, 'run', { task: 'busy' }],
    [remote, 'archived', true],
    [remote, 'threadAccountMismatch', true],
    [snapshot.accounts[1], 'online', false],
    [snapshot.accounts[1], 'accountChanged', true],
    [snapshot.accounts[1], 'name', 'Renamed'],
    [p, 'accountRecommendations', undefined],
    [task, 'status', 'failed'],
    [task.attempts[0], 'accountId', 'default'],
    [task.attempts[0], 'worker', 'local'],
    [task.attempts[0], 'provider', 'claude'],
  ]) {
    const before = obj[key]
    obj[key] = value
    await fallback()
    obj[key] = before
  }
  p.tasks.push({ ...task, id: 'queued', status: 'queued', attempts: [] })
  await fallback()
  p.tasks.pop()
  await prior()
  p.activityStale = true
  await show()
  assert.equal(await match.count(), 0)
  p.activityStale = false
  const preferences = p.accountRecommendations
  p.accountRecommendations = { revision: 2, order: [] }
  await show()
  assert.equal(await match.count(), 0)
  p.accountRecommendations = preferences
  p.paused = true
  await prior()
  assert.match(await match.innerText(), /Project paused/)
  p.paused = false
  local.cwd = '/other'
  p.tasks.push({ ...task, worker: 'lead', id: 'active', status: 'working', attempts: [], files: 'src/shop' })
  await show()
  await page.locator('[name=files]').fill('src/shop/cart.ts')
  await fallback()
  await page.locator('[name=files]').fill('src/shopper/cart.ts')
  await prior()
  await goal.fill('Fix this')
  assert.equal(await match.count(), 0)
  local.goal = { text: 'Protect billing flows', revision: 1, at: 1 }
  await show()
  await goal.fill('Fix billing')
  assert.match(await match.innerText(), /Goal · Protect billing flows/)
  await page.getByLabel('Draft a mission for my review').check()
  assert.equal(await match.count(), 0)
  assert.deepEqual(await events(), [])
})
