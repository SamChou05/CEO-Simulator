import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
const ids = (page) =>
  page.locator('.team-map-node').evaluateAll((nodes) => nodes.map((node) => node.dataset.worker).sort())
const names = ['Rio', 'Ada', 'Iris', 'Sage']
const matches = ['agent-1', 'agent-7', 'agent-12', 'agent-18']
const accounts = ['Default', 'Studio West'].map((name, i) => ({
  id: i ? 'studio' : 'default',
  name,
  provider: 'codex',
  online: true,
  signedIn: true,
  models: [],
}))

function configure({ p }) {
  p.workers = Array.from({ length: 20 }, (_, i) => {
    const id = 'agent-' + i
    return {
      id,
      name: names[matches.indexOf(id)] ?? 'Agent ' + i,
      role: 'Engineer',
      skin: i % 8,
      accountId: accounts[i % 2].id,
      chat: [],
    }
  })
  p.tasks = p.workers.map((w, i) => ({
    id: 'job' + i,
    worker: w.id,
    title: 'Task ' + i,
    status: 'completed',
    at: 2,
    deps: [],
  }))
  p.missions = names.map((name, i) => ({
    id: 'mission' + i,
    goal: 'Work with ' + name,
    at: 1,
    steps: p.tasks.slice(i * 5, i * 5 + 5).map((t, j) => ({ id: 'stage' + j, task: t.id })),
  }))
  p.messages = [
    [1, 7],
    [7, 12],
    [12, 18],
    [18, 1],
    [1, 18],
    [18, 7],
    [7, 1],
    [2, 1],
    [12, 14],
    [7, 8],
    [9, 7],
    [17, 18],
    [2, 0],
  ]
    .map(([a, b], i) => ({
      id: 'receipt' + i,
      from: p.workers[a].id,
      to: p.workers[b].id,
      task: 'job' + a,
      kind: 'message',
      state: 'received',
      at: i + 4,
      receivedAt: i + 5,
      text: 'Report from ' + a + ' to ' + b,
    }))
    .reverse()
}

test('Find captures exact matches across accounts and returns to the full map, pan, zoom and undo history', async (t) => {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, p, actions, errors, button } = app
  await page.setViewportSize({ width: 1280, height: 720 })
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const canvas = map.getByRole('region', { name: 'Map canvas' })
  const scroll = () => canvas.evaluate((el) => [el.scrollLeft, el.scrollTop])
  const finder = control('Find agents by account')
  const query = page.getByRole('searchbox', { name: 'Search accounts and agents' })
  const dialog = page.getByRole('dialog')
  const apply = async () => {
    await canvas.press('ControlOrMeta+f')
    await query.fill('Frontend')
    assert.equal(await dialog.locator('.map-account-results button').count(), 4)
    assert.match(await dialog.innerText(), /Studio West.*Frontend.*Default.*Frontend/s)
    await button('Show 4 matches').press('Enter')
    await settle(page)
    assert.deepEqual(await ids(page), [...matches].sort())
  }
  await control('Customize map').waitFor()
  await page.evaluate((state) => window.publish(state), {
    projects: [p],
    accounts,
    models: [],
    online: true,
    signedIn: true,
  })
  await control('Customize map').click()
  await page.getByRole('switch', { name: 'Compact cards' }).check()
  await button('Done').click()
  for (const name of names) {
    await finder.click()
    await query.fill(name)
    await query.press('Enter')
    await control('Add map label').click()
    const label = page.getByRole('textbox', { name: 'Map label' })
    await label.fill('Frontend')
    await label.press('Enter')
    await control('Clear selection').click()
  }
  await control('Move Rio').press('ArrowRight')
  await control('Reset layout').waitFor()
  await control('Zoom in').click()
  await settle(page)
  await canvas.evaluate((el) => el.scrollTo(48, 321))
  await apply()
  assert.equal(await control('Reset zoom').innerText(), '100%')
  assert.equal(await control('Move Rio').count(), 0)
  assert.equal(await map.locator('.team-map-link').count(), 5)
  assert.equal(await map.locator('.mi-row').count(), 5)
  await canvas.press('ControlOrMeta+z')
  await control('Zoom in').click()
  await control('Zoom in').click()
  await control('Messages').click()
  assert.equal(await map.locator('.map-message-filter b').innerText(), '7')
  await control('Replay messages').click()
  assert.equal(await map.getByRole('slider', { name: 'Message number' }).getAttribute('max'), '7')
  await control('Pair only').click()
  assert.equal((await ids(page)).length, 2)
  await control('Close replay').click()
  assert.deepEqual(await ids(page), [...matches].sort())
  assert.equal(await control('Reset zoom').innerText(), '120%')
  await control('Show all agents').press('Enter')
  await settle(page)
  assert.equal((await ids(page)).length, 20)
  assert.equal(await control('Reset zoom').innerText(), '110%')
  assert.deepEqual(await scroll(), [48, 321])
  await control('Reset layout').waitFor()
  await canvas.press('ControlOrMeta+z')
  assert.equal(await control('Reset layout').count(), 0)
  await control('Fit to view').click()
  await apply()
  await page.setViewportSize({ width: 390, height: 844 })
  await settle(page)
  const allVisible = await canvas.evaluate((el) => {
    const v = el.getBoundingClientRect()
    return [...el.querySelectorAll('.map-card')].every((node) => {
      const r = node.getBoundingClientRect()
      return r.width >= 160 && r.y >= v.y && r.bottom <= v.bottom + 1
    })
  })
  assert.ok(allVisible)
  await map.locator('.team-map-link').first().click()
  await map.locator('.mi-row').first().click()
  await dialog.getByRole('button', { name: 'Show on Map', exact: true }).click()
  await map.locator('.mi-row[aria-current=true]').waitFor()
  assert.equal(await control('Show all agents').count(), 0)
  assert.equal((await ids(page)).length, 20)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Manual selection retains stable IDs across searches, limits new connections and handles missing agents', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, show, button, project: p, errors } = app
  p.demo = false
  configure({ p })
  p.completionRules = [
    [1, 7],
    [1, 12],
    [2, 1],
  ].map(([a, b], i) => ({
    id: 'r' + i,
    from: 'agent-' + a,
    to: 'agent-' + b,
    fromAccount: accounts[a % 2].id,
    toAccount: accounts[b % 2].id,
    note: 'Rule ' + i,
    defer: true,
    includeResult: false,
  }))
  await show()
  await page.setViewportSize({ width: 320, height: 568 })
  const query = page.getByRole('searchbox')
  const results = page.locator('.map-account-results:visible button')
  const finder = button('Find agents by account')
  const select = async (name) => {
    await query.fill(name)
    await query.press('ArrowDown')
    await page.keyboard.press('Space')
    assert.equal(await results.getAttribute('aria-pressed'), 'true')
  }
  await finder.tap()
  await button('Select agents').tap()
  await select('Rio')
  await select('Ada')
  await button('Show 2 agents').tap()
  assert.deepEqual(await ids(page), ['agent-1', 'agent-7'])
  await button('Rules 1').click()
  assert.equal(await page.locator('.team-map-link').count(), 1)
  await button('New rule').click()
  await button('Find sender').click()
  assert.equal(await results.count(), 2)
  assert.equal(await button('Select agents').count(), 0)
  await query.fill('Rio')
  await query.press('Enter')
  await button('Find recipient').click()
  assert.equal(await results.count(), 1)
  assert.match(await results.innerText(), /Ada/)
  await query.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', worker: 'agent-1', source: 'agent-7', tab: 'rule' },
  ])
  await button('All').click()
  await button('Edit agent selection').tap()
  await select('Iris')
  await button('Show 3 agents').tap()
  p.workers[1].name = 'Builder'
  p.workers[2].name = 'Rio'
  p.workers.reverse()
  await show()
  assert.deepEqual(await ids(page), ['agent-1', 'agent-12', 'agent-7'])
  await button('Files').click()
  assert.equal(await page.locator('.map-files .map-card').count(), 3)
  await button('All').click()
  const invalid = structuredClone(p)
  invalid.workers.push({ ...p.workers.find((w) => w.id === 'agent-1'), archived: true })
  await show(invalid)
  assert.deepEqual(await ids(page), ['agent-12', 'agent-7'])
  await page.getByText(/1 unavailable/).waitFor()
  for (const w of invalid.workers) if (matches.includes(w.id)) w.archived = true
  await show(invalid)
  assert.deepEqual(await ids(page), [])
  assert.equal(await button('Connect').count(), 0)
  await page.getByText('No selected agents available').waitFor()
  await button('Show all agents').tap()
  assert.equal((await ids(page)).length, 16)
  await show(p, 'mission0')
  await finder.click()
  await query.fill('Iris')
  assert.equal(await results.count(), 0)
  await query.fill('')
  await button('Select agents').click()
  await select('Ada')
  await select('Builder')
  await button('Show 2 agents').click()
  assert.deepEqual(await ids(page), ['agent-1', 'agent-7'])
  await button('Messages').click()
  assert.equal(await page.locator('.map-message-filter b').innerText(), '1')
  await show(p, 'mission1')
  assert.equal(await button('Show all agents').count(), 0)
  await show(p, 'mission0')
  assert.equal(await button('Show all agents').count(), 0)
  assert.deepEqual(errors, [])
})

test('Choosing every current agent is still an exact snapshot when a matching name or role joins', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, show, button, project: p, errors } = app
  p.demo = false
  configure({ p })
  const later = p.workers.splice(2)
  await show()
  await button('Find agents by account').click()
  await page.getByRole('searchbox').fill('Engineer')
  await button('Show 2 matches').click()
  p.workers.push(...later)
  await show()
  assert.deepEqual(await ids(page), ['agent-0', 'agent-1'])
  await button('Find agents by account').click()
  await page.getByRole('searchbox').fill('Sage')
  await page.keyboard.press('Enter')
  assert.equal(await button('Show all agents').count(), 0)
  assert.equal((await ids(page)).length, 20)
  assert.equal(await button('Focus Sage').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
})
