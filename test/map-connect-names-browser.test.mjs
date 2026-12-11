// Offline Chromium. Only a reviewed composer may address the selected agents.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('pick by name in one dialog, change the sender and review the exact direction', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, errors, project, show } = app
  await button('Connect by name').click()
  const dialog = page.getByRole('dialog')
  const query = dialog.getByRole('searchbox')
  await query.fill('Nova')
  await query.press('Enter')
  assert.equal(await dialog.getAttribute('aria-label'), 'Find recipient')
  assert.equal(await query.inputValue(), '')
  assert.ok(await query.evaluate((q) => q === document.activeElement))
  await query.fill('Fern')
  await button('Change sender').click()
  assert.equal(await dialog.getAttribute('aria-label'), 'Find sender')
  assert.equal(await query.inputValue(), '')
  await query.fill('Pip')
  await query.press('Enter')
  assert.equal(await dialog.locator('.map-wire-context bdi').innerText(), 'Pip')
  await query.fill('Nova')
  await query.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  const opened = () => page.evaluate(() => window.opened.splice(0))
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Pip', source: 'Nova' }])
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Rules').click()
  await button('New rule').press('c')
  await query.fill('Fern')
  await query.press('Enter')
  await query.fill('Atlas')
  await query.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Fern', source: 'Atlas', tab: 'rule' }])
  // If agents change while the second picker is open, never target a replacement.
  await button('New rule').press('c')
  await query.fill('Atlas')
  await query.press('Enter')
  project.workers.find((w) => w.id === 'Atlas').name = 'Different sender'
  await show()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await opened(), [])
  assert.deepEqual(errors, [])
})

test('an ambiguous search never advances on Enter and Escape can return to the map', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project, show, errors } = app
  project.workers[0].name = project.workers[1].name = 'Finn'
  await show()
  await button('Connect').press('c')
  const dialog = page.getByRole('dialog', { name: 'Find sender' })
  const query = dialog.getByRole('searchbox')
  await query.fill('finn')
  await query.press('Enter')
  assert.equal(await dialog.locator('.map-account-results button').count(), 2)
  await query.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await page.keyboard.press('Escape')
  await button('Connect').waitFor()
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
