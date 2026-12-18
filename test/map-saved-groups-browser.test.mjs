import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

const key = 'relay:map-groups:v1:["garden",false]'
const group = { name: 'Frontend', ids: ['agent-0', 'agent-1', 'agent-2', 'agent-3'] }

async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, show, project: p, errors } = app
  p.id = 'garden'
  p.demo = false
  p.workers = ['Rio', 'Ada', 'Iris', 'Sage', 'Scout'].map((name, i) => ({
    id: 'agent-' + i,
    name,
    role: i < 2 ? 'Engineer' : 'Designer',
    skin: i,
    chat: [],
  }))
  p.messages = []
  p.tasks = p.workers.map(({ id }, i) => ({
    id: 'job' + i,
    worker: id,
    title: 'Private task ' + i,
    status: 'completed',
    deps: [],
    at: 2,
  }))
  p.missions = [
    {
      id: 'run',
      goal: 'Branch',
      at: 1,
      steps: [
        { id: 'step1', task: 'job0' },
        { id: 'step2', task: 'job1' },
      ],
    },
  ]
  await show()
  t.after(() => assert.deepEqual(errors, []))
  const query = page.getByRole('searchbox')
  const finder = button('Find agent')
  const browse = async () => {
    await finder.click()
    await button('Saved groups').click()
  }
  const storage = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const publish = (list) =>
    page.evaluate(
      ([key, list]) => {
        localStorage.setItem(key, JSON.stringify(list))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      [key, list],
    )
  const ids = () =>
    page.locator('.team-map-node').evaluateAll((els) => els.map((el) => el.dataset.worker).sort())
  return {
    ...app,
    query,
    finder,
    browse,
    storage,
    publish,
    ids,
    field: page.getByRole('textbox', { name: 'Group name' }),
  }
}

test('Find saves only explicitly chosen names and IDs, with temporary focus and keyboard editing', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, load, button, finder, query, browse, storage, ids, field } = app
  await finder.click()
  assert.equal(await button('Saved groups').count(), 0)
  await query.fill('Engineer')
  await button('Show 2 matches').click()
  await button('Edit agent selection').press('Enter')
  for (const name of ['Iris', 'Sage']) {
    await query.fill(name)
    await query.press('Enter')
  }
  await button('Save group').press('Enter')
  assert.equal(await storage(), null)
  assert.ok(await field.evaluate((el) => document.activeElement === el))
  await field.fill('Ignored')
  await field.press('Escape')
  assert.equal(await query.inputValue(), 'Sage')
  assert.ok(await query.evaluate((el) => document.activeElement === el))
  await button('Save group').click()
  await field.fill('  Frontend  ')
  await field.press('Enter')
  await button('Show group Frontend').waitFor()
  assert.deepEqual(await storage(), [group])
  await page.keyboard.press('Escape')
  await query.press('Escape')
  assert.deepEqual(await ids(), ['agent-0', 'agent-1'])
  await load()
  assert.equal((await ids()).length, 5)
  await finder.click()
  assert.doesNotMatch(await page.getByRole('dialog').innerText(), /Frontend/)
  await button('Saved groups').click()
  await button('Show group Frontend').press('Enter')
  assert.deepEqual(await ids(), group.ids)
  await button('Connect').click()
  await button('Find sender').click()
  assert.equal(await button('Saved groups').count(), 0)
  assert.equal(await page.locator('.map-account-results:visible button').count(), 4)
  await query.press('Escape')
  await button('Cancel').click()
  await button('Edit agent selection').click()
  await button('Save group').click()
  await field.fill(' frontend ')
  assert.equal(await button('Save group').isDisabled(), true)
  await button('Cancel').click()
  await query.press('Escape')
  await browse()
  await button('Manage group Frontend').click()
  await field.fill('Forms')
  await field.press('Enter')
  await button('Manage group Forms').click()
  assert.deepEqual(await storage(), [{ ...group, name: 'Forms' }])
  await button('Remove').click()
  await button('Cancel').click()
  assert.equal((await storage()).length, 1)
  await button('Manage group Forms').click()
  await button('Remove').click()
  await button('Remove group').click()
  await button('Back to Find').click()
  assert.equal(await button('Saved groups').count(), 0)
  assert.equal(await storage(), null)
  assert.deepEqual(await ids(), group.ids)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('A group on a phone previews only unambiguous, active agents on the current mission and project', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, show, finder, browse, storage, publish, ids, project: p } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await publish([group])
  for (const other of [
    { ...p, id: 'elsewhere' },
    { ...p, demo: true },
  ]) {
    await show(other)
    await finder.tap()
    assert.equal(await button('Saved groups').count(), 0)
    await page.keyboard.press('Escape')
  }
  await show(p, 'run')
  await browse()
  const list = page.locator('.map-group-list')
  assert.match(await list.innerText(), /Rio, Ada/)
  assert.match(await list.innerText(), /2 outside this mission/)
  assert.doesNotMatch(await list.innerText(), /Sage|Iris|Scout/)
  await button('Show group Frontend').tap()
  assert.deepEqual(await ids(), ['agent-0', 'agent-1'])
  assert.deepEqual(await storage(), [group])
  const stale = structuredClone(p)
  stale.workers[0].name = 'River'
  stale.workers[4].name = 'Rio'
  stale.workers[1].archived = true
  stale.workers.push({ ...stale.workers[2], archived: true })
  stale.workers.splice(3, 1)
  await show(stale)
  await browse()
  assert.match(await list.innerText(), /River/)
  assert.doesNotMatch(await list.innerText(), /Rio/)
  assert.match(await list.innerText(), /1 archived · 1 missing · 1 duplicate ID/)
  await button('Show group Frontend').tap()
  assert.deepEqual(await ids(), ['agent-0'])
  await show(p)
  assert.deepEqual(await ids(), ['agent-0'])
  await button('Show all agents').click()
  stale.workers[0].archived = true
  await show(stale)
  await browse()
  assert.ok(await button('Show group Frontend').isDisabled())
  await publish([{ name: group.name, ids: ['agent-4', 'agent-4'] }])
  await page.getByText('Missing or duplicate saved IDs').waitFor()
  assert.ok(await button('Show group Frontend').isDisabled())
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('A changed roster or edit in another tab cannot silently replace a saved group', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, show, finder, query, browse, storage, publish, field, project: p } = app
  await finder.click()
  await button('Select agents').click()
  await query.fill('Rio')
  await query.press('Enter')
  await button('Save group').click()
  await field.fill('One')
  const stale = structuredClone(p)
  stale.workers[0].archived = true
  await show(stale)
  await page.getByText('1 archived').waitFor()
  assert.ok(await button('Save group').isDisabled())
  await button('Cancel').click()
  await query.press('Escape')
  assert.equal(await storage(), null)
  await show()
  await publish([group])
  await browse()
  await button('Manage group Frontend').click()
  await button('Remove').click()
  const replacement = { ...group, ids: ['agent-1', 'agent-2'] }
  await publish([replacement])
  await page.getByText(/Group changed/).waitFor()
  assert.ok(await button('Remove group').isDisabled())
  assert.deepEqual(await storage(), [replacement])
})

test('Find reports a tab-only save when browser storage refuses writes', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, finder, query, storage, field, ids } = app
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (k === key) throw new Error('Storage unavailable')
      return write.call(this, k, value)
    }
  }, key)
  await finder.click()
  await button('Select agents').click()
  await query.fill('Rio')
  await query.press('Enter')
  await button('Save group').click()
  await field.fill('Research')
  await field.press('Enter')
  await page.getByText('Only available in this tab. Browser storage is unavailable.').waitFor()
  assert.equal(await storage(), null)
  await button('Back to Find').click()
  await button('Find one').click()
  await query.fill('Engineer')
  await button('Saved groups').click()
  await button('Show group Research').click()
  assert.deepEqual(await ids(), ['agent-0'])
})
