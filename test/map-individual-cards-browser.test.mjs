// Offline browser with the Orbit fixture. Preferences must never alter agent data.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, button, errors } = app
  const look = page.getByRole('dialog', { name: 'Customize map', exact: true })
  const dialog = page.getByRole('dialog', { name: 'Individual cards' })
  const open = async () => {
    await button('Customize map').click()
    await button('Customize individual cards').click()
    await dialog.waitFor()
  }
  const field = (name) => dialog.getByRole('combobox', { name, exact: true })
  const card = (name) => page.locator('[data-worker="' + name + '"] .map-card')
  const key = 'relay:card-fields:v1:' + JSON.stringify([project.id, !!project.demo])
  const saved = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  t.after(() => assert.deepEqual(errors, []))
  return { ...app, look, dialog, open, field, card, saved, key }
}

test('individual cards inherit the rest of the layout and keep the verified exchange tied to one agent', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, look, dialog, open, field, card, load, saved } = app
  await button('Focus Nova').click()
  await open()
  assert.equal(await field('Agent card').inputValue(), 'Nova')
  await field('Heading').selectOption('exchange')
  await field('Avatars').selectOption('no')
  await field('Branch and checkout').selectOption('yes')
  const preview = dialog.locator('.map-card-exchange')
  await preview.waitFor()
  assert.equal(await preview.textContent(), await card('Nova').locator('.map-card-exchange').textContent())
  assert.equal(await page.locator('.team-map .map-card-exchange').count(), 1)
  assert.deepEqual(await saved(), [{ id: 'Nova', heading: 'exchange', avatars: false, checkout: true }])
  await field('Agent card').selectOption('Fern')
  await field('Heading').selectOption('role')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await button('Customize individual cards').evaluate((el) => el === document.activeElement))
  await look.getByRole('switch', { name: 'Branch and checkout' }).uncheck()
  await look.getByRole('button', { name: 'Agent', exact: true }).click()
  await button('Done').click()
  await load()
  assert.equal(await card('Nova').getAttribute('data-heading'), 'exchange')
  assert.equal(await card('Fern').getAttribute('data-heading'), 'role')
  assert.equal(await card('Atlas').getAttribute('data-heading'), 'agent')
  assert.equal(await card('Nova').locator('.map-card-checkout').count(), 1)
  assert.equal(await card('Fern').locator('.map-card-checkout').count(), 0)
  assert.equal(await page.locator('.team-map .map-card-exchange').count(), 1)
  await button('Work').click()
  assert.equal(await card('Nova').locator('.map-card-exchange').count(), 0)
  await open()
  await field('Agent card').selectOption('Nova')
  await dialog.getByText(/Showing the task until/).waitFor()
  await button('Use map defaults').click()
  assert.deepEqual(await saved(), [{ id: 'Fern', heading: 'role' }])
  assert.equal(await card('Nova').getAttribute('data-heading'), 'agent')
  assert.equal(await card('Nova').locator('.map-card-checkout').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('phone card settings stay within the screen and follow one identity across a mission and a rename', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, project, button, dialog, open, field, show, saved, card } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await open()
  await field('Agent card').selectOption('Nova')
  await field('Heading').selectOption('role')
  for (const [width, height] of [
    [320, 568],
    [640, 320],
  ]) {
    await page.setViewportSize({ width, height })
    await field('Branch and checkout').scrollIntoViewIfNeeded()
    assert.ok(
      await dialog.evaluate(
        (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight + 1,
      ),
    )
    assert.ok(await dialog.locator('.map-look-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await button('Close card settings').click()
  await button('Done').click()
  const nova = project.workers.find((w) => w.id === 'Nova')
  nova.name = 'Renamed developer'
  project.workers.reverse()
  await show(project, 'audit')
  assert.equal(await card('Nova').getAttribute('data-heading'), 'role')
  await show({ ...project, id: 'other' })
  assert.equal(await card('Nova').getAttribute('data-heading'), 'task')
  await show()
  await open()
  assert.equal(await field('Agent card').inputValue(), 'Nova')
  project.workers.push({ ...nova, name: 'Conflict' })
  await show()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await saved(), [{ id: 'Nova', heading: 'role' }])
  await button('Customize individual cards').click()
  assert.equal(await field('Agent card').locator('option[value=Nova]').count(), 0)
})

test('malformed settings do not replace map defaults and failed browser writes remain temporary', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, field, key, load, open, card, dialog, saved } = app
  const damaged = [
    { id: 'Nova', heading: '__proto__', avatars: 'false', tone: 'sand' },
    { id: 'Atlas', heading: 'role' },
    { id: 'Atlas', heading: 'agent' },
  ]
  await page.evaluate(([key, data]) => localStorage.setItem(key, JSON.stringify(data)), [key, damaged])
  await load()
  for (const name of ['Nova', 'Atlas']) assert.equal(await card(name).getAttribute('data-heading'), 'task')
  await page.evaluate((key) => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (k === key) throw Error('full')
      return write.call(this, k, v)
    }
  }, key)
  await open()
  await field('Agent card').selectOption('Nova')
  await field('Heading').selectOption('agent')
  assert.match(await dialog.getByRole('alert').innerText(), /only in this tab/)
  assert.equal(await card('Nova').getAttribute('data-heading'), 'agent')
  assert.deepEqual(await saved(), damaged)
})
