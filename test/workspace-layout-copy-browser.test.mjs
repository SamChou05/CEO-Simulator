// Offline Chromium with a synthetic project and browser-local saved layouts.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:workspace-layouts:v1'
const saved = (page) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
const publish = (page, rows) =>
  page.evaluate(
    ({ key, rows }) => {
      const newValue = JSON.stringify(rows)
      localStorage.setItem(key, newValue)
      window.dispatchEvent(new StorageEvent('storage', { key, newValue }))
    },
    { key, rows },
  )

async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button } = app
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  const name = page.getByLabel('Layout name', { exact: true })
  await name.fill('Planning')
  await name.press('Enter')
  await button('Duplicate layout Planning').waitFor()
  return { ...app, name }
}

test('duplicate the chosen scoped snapshot while Office stays active', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, name, errors, actions } = app
  const [source] = await saved(page)
  Object.assign(source.map, {
    key: 'other-mission',
    view: { layer: 'Messages', filter: 'Questions', group: { ids: ['a', 's'], zoom: 80 } },
    positions: [{ id: 'a', x: 0.3, y: 0.4 }],
    zoom: 'fit',
  })
  source.files = { side: 'left', width: 380 }
  source.terminal = { dock: true, height: 400 }
  await publish(page, [source])
  await button('Close settings').click()
  await button('Office').click()
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  await name.fill('Unfinished draft')
  const start = button('Duplicate layout Planning')
  await start.click()
  assert.ok(await button('Duplicate layout').isDisabled())
  await name.fill('  pLANNing  ')
  assert.ok(await button('Duplicate layout').isDisabled())
  await name.press('Escape')
  assert.equal(await name.inputValue(), 'Unfinished draft')
  await page.setViewportSize({ width: 320, height: 600 })
  await start.click()
  await name.fill('  Team questions  ')
  await name.press('Enter')
  await button('Duplicate layout Team questions').waitFor()
  assert.equal(await name.inputValue(), 'Unfinished draft')
  const region = page.getByRole('region', { name: 'Saved layouts' })
  assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const [copy, original] = await saved(page)
  assert.deepEqual(original, source)
  assert.notEqual(copy.id, original.id)
  assert.deepEqual(copy, { ...source, id: copy.id, name: 'Team questions' })
  assert.ok(await button('Restore layout Team questions').isDisabled())
  await name.press('Enter')
  await button('Edit layout Unfinished draft').waitFor()
  assert.equal((await saved(page))[0].page, 'office')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('reject stale copies and protect persistent layouts when storage fails', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, name, errors } = app
  const [source] = await saved(page)
  const start = button('Duplicate layout Planning')
  await start.click()
  await name.fill('Copy')
  const other = { ...source, id: 'other', name: 'Copy' }
  await publish(page, [other, source])
  await page.getByText('Choose a different layout name.').waitFor()
  assert.ok(await button('Duplicate layout').isDisabled())
  await name.fill('Different')
  await publish(page, [other])
  await page.getByText(/This layout changed/).waitFor()
  assert.ok(await button('Duplicate layout').isDisabled())
  await name.press('Escape')
  await publish(page, [other, source])
  await start.click()
  await name.fill('Temporary')
  await page.evaluate((key) => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, value) {
      if (k === key) throw new DOMException('Full', 'QuotaExceededError')
      return set.call(this, k, value)
    }
  }, key)
  await name.press('Enter')
  await page.getByText('Changes to saved layouts are temporary in this tab.').waitFor()
  await button('Duplicate layout Temporary').waitFor()
  assert.deepEqual(await saved(page), [other, source])
  assert.deepEqual(errors, [])
})
