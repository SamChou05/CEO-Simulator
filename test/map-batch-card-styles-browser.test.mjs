// All edits use the offline Orbit fixture and browser-local preferences.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, button, errors } = app
  const key = 'relay:card-fields:v1:' + JSON.stringify([project.id, !!project.demo])
  const dialog = page.getByRole('dialog', { name: 'Individual cards' })
  const checkbox = (id) =>
    dialog.getByRole('checkbox', { name: project.workers.find((w) => w.id === id).name, exact: true })
  async function open() {
    await button('Customize individual cards').click()
    await dialog.getByRole('combobox', { name: 'Agent card' }).selectOption('Nova')
    await button('Edit multiple cards').click()
  }
  const field = (name) => dialog.getByRole('combobox', { name, exact: true })
  const read = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  t.after(() => assert.deepEqual(errors, []))
  return { ...app, key, dialog, checkbox, open, field, read }
}

test('batch preview preserves mixed fields, inherits map defaults and merges the latest preferences', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, key, button, open, field, checkbox, dialog, read, load } = app
  const entries = [
    { id: 'Nova', heading: 'role', avatars: false, account: true, model: false },
    { id: 'Fern', account: false, avatars: true },
    { id: 'Atlas', heading: 'role' },
  ]
  await page.evaluate(([key, entries]) => localStorage.setItem(key, JSON.stringify(entries)), [key, entries])
  await load()
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Customize map').click()
  await open()
  await checkbox('Fern').check()
  assert.equal(await field('Account names').locator('option:checked').innerText(), 'Keep mixed values')
  await field('Heading').selectOption('agent')
  await field('Avatars').selectOption('map')
  await field('Model and reasoning').selectOption('true')
  await field('Model and reasoning').selectOption('keep')
  const summary = await dialog.getByRole('status').innerText()
  for (const word of ['Nova', 'Fern', 'Heading · Agent', 'Avatars · Use map default'])
    assert.ok(summary.includes(word))
  assert.ok(await dialog.locator('.map-look-scroll').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.deepEqual(await read(), entries)
  entries[0].checkout = false
  await page.evaluate(([key, entries]) => localStorage.setItem(key, JSON.stringify(entries)), [key, entries])
  await button('Apply changes').click()
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await button('Customize individual cards').evaluate((el) => el === document.activeElement))
  await load()
  assert.deepEqual(await read(), [
    { id: 'Nova', heading: 'agent', account: true, model: false, checkout: false },
    { id: 'Fern', heading: 'agent', account: false },
    entries[2],
  ])
  assert.equal(await page.locator('[data-worker="Fern"] .map-card').getAttribute('data-heading'), 'agent')
})

test('batch drafts follow stable IDs and cancel on Escape, conflicts, or project changes', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, project, button, open, field, checkbox, dialog, read, show } = app
  await button('Customize map').click()
  await open()
  await checkbox('Fern').check()
  await field('Heading').selectOption('role')
  const fern = project.workers.find((w) => w.id === 'Fern')
  fern.name = 'Renamed reviewer'
  project.workers.reverse()
  await show()
  assert.ok(await checkbox('Fern').isChecked())
  assert.match(await dialog.getByRole('status').innerText(), /Renamed reviewer/)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await open()
  assert.equal(await checkbox('Fern').isChecked(), false)
  assert.ok(await button('Apply changes').isDisabled())
  await checkbox('Fern').check()
  await field('Heading').selectOption('role')
  await show({ ...project, workers: [...project.workers, { ...fern }] })
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await read(), null)
  await show()
  await open()
  await checkbox('Fern').check()
  await field('Avatars').selectOption('true')
  await show({ ...project, id: 'another-project' })
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await read(), null)
})

test('select all previews a fixed set of visible cards until the user applies changes', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, project, button, open, field, checkbox, dialog, read, show } = app
  await page.setViewportSize({ width: 320, height: 568 })
  const extra = Array.from({ length: 25 }, (_, i) => ({
    ...project.workers[0],
    id: 'extra-' + i,
    name: 'Extra ' + i,
  }))
  project.workers.push(...extra)
  await show()
  await button('Customize map').click()
  await open()
  await button('Select all').click()
  assert.equal(await dialog.locator('input:checked').count(), 30)
  await field('Account names').selectOption('false')
  await button('Clear selection').click()
  assert.ok(await button('Apply changes').isDisabled())
  await button('Select all').click()
  await checkbox('Nova').uncheck()
  project.workers.push({ ...extra[0], id: 'newcomer', name: 'New arrival' })
  await show()
  assert.ok(!(await checkbox('newcomer').isChecked()))
  assert.match(await dialog.getByRole('status').innerText(), /Apply to 29 cards/)
  await button('Apply changes').click()
  const saved = await read()
  assert.deepEqual(
    saved.map((w) => w.id).sort(),
    project.workers
      .filter((w) => w.id !== 'Nova' && w.id !== 'newcomer')
      .map((w) => w.id)
      .sort(),
  )
  assert.ok(saved.every((w) => w.account === false))
})
