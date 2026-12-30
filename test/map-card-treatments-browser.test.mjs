// Source-bundled Orbit fixture. No live providers or user preferences.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

async function setup(t) {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project, button, errors } = board
  const key = 'relay:card-fields:v1:' + JSON.stringify([project.id, !!project.demo])
  const dialog = page.getByRole('dialog', { name: 'Individual cards' })
  const field = (name) => dialog.getByRole('combobox', { name, exact: true })
  const radio = (name) => dialog.getByRole('radio', { name, exact: true })
  const card = (name) => page.locator('[data-worker="' + name + '"] .map-card')
  const saved = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  async function open(id) {
    await button('Customize map').click()
    await button('Customize individual cards').click()
    await field('Agent card').selectOption(id)
  }
  t.after(() => assert.deepEqual(errors, []))
  return { ...board, key, dialog, field, radio, card, saved, open }
}

const canvas = (card) => card.locator('canvas').evaluate((el) => el.toDataURL())

test('card presets preserve model-driven portraits, preserve detail choices and leave sender colors alone', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, dialog, field, radio, card, saved, load, open } = app
  const nova = card('Nova')
  const original = await canvas(nova)
  await button('Customize map').click()
  await button('Sender').click()
  await button('Done').click()
  const sender = await nova.getAttribute('data-stripe')
  const bounds = await nova.boundingBox()
  await open('Nova')
  await field('Heading').selectOption('role')
  await field('Branch and checkout').selectOption('no')
  const preview = dialog.locator('.individual-preview .map-card')
  for (const [name, emphasis] of [
    ['Orbit', 'stripe'],
    ['Grove', 'fill'],
    ['Spark', 'border'],
  ]) {
    await button(name).click()
    assert.equal(await button(name).getAttribute('aria-pressed'), 'true')
    assert.equal(await nova.getAttribute('data-emphasis'), emphasis)
    assert.equal(await preview.getAttribute('data-emphasis'), emphasis)
    assert.equal(await canvas(preview), await canvas(nova))
    assert.equal(await canvas(nova), original)
    assert.equal(await nova.getAttribute('data-stripe'), sender)
    assert.equal(await nova.getAttribute('data-heading'), 'role')
    assert.equal(await nova.locator('.map-card-checkout').count(), 0)
    assert.deepEqual(await nova.boundingBox(), bounds)
  }
  assert.equal(await radio('Bunny').count(), 0)
  assert.equal(await radio('Agent avatar').count(), 0)
  await radio('Rose').check()
  await button('Stripe').click()
  const color = (pseudo) => nova.evaluate((el, p) => getComputedStyle(el, p).backgroundColor, pseudo)
  const day = await color('::after')
  assert.notEqual(day, await color('::before'))
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  assert.notEqual(await color('::after'), day)
  const customized = await canvas(nova)
  assert.deepEqual(await saved(), [
    {
      id: 'Nova',
      emphasis: 'stripe',
      color: 'Rose',
      heading: 'role',
      checkout: false,
    },
  ])
  await load()
  assert.equal(await canvas(nova), customized)
  assert.equal(await page.locator('.team-map .map-card[data-emphasis]').count(), 1)
  await open('Nova')
  await button('Use map defaults').click()
  assert.equal(await canvas(nova), original)
  assert.equal(await nova.getAttribute('data-emphasis'), null)
  assert.equal(await nova.getAttribute('data-stripe'), sender)
  assert.equal(await saved(), null)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('phone previews and styled cards keep warning rows, model portraits, label colors and chat accessible', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, project, show, button, dialog, field, radio, card, open } = app
  project.demo = false
  const atlas = project.workers[0]
  atlas.accountId = 'missing'
  atlas.queuePaused = true
  atlas.run = {
    turn: 'run',
    task: project.tasks.find((task) => task.worker === atlas.id).id,
    settings: { model: 'gpt-5.3-codex', effort: 'high' },
  }
  await show()
  await page.setViewportSize({ width: 320, height: 568 })
  const node = card('Atlas')
  await node.locator('.map-card-focus').tap()
  await button('Add map label').tap()
  await page.getByRole('radio', { name: 'Teal' }).check()
  await button('Save label').tap()
  await open('Atlas')
  await field('Account names').selectOption('no')
  await field('Avatars').selectOption('no')
  assert.equal(await node.locator('canvas').count(), 0)
  await field('Avatars').selectOption('yes')
  assert.equal(await field('Avatars').inputValue(), 'yes')
  await radio('Blue').check()
  await button('Border').tap()
  const preview = dialog.locator('.individual-preview .map-card')
  const portrait = await canvas(preview)
  await field('Model and reasoning').selectOption('no')
  assert.equal(await node.locator('.model-hint').count(), 0)
  assert.equal(await canvas(node), portrait)
  await field('Model and reasoning').selectOption('yes')
  assert.equal(await canvas(node), portrait)
  assert.ok(
    await dialog
      .locator('.card-editor')
      .evaluate(
        (el) =>
          el.scrollWidth <= el.clientWidth &&
          el.querySelector('.individual-preview').getBoundingClientRect().top >=
            el.getBoundingClientRect().top - 1,
      ),
  )
  for (const root of [node, preview]) {
    assert.equal(await root.locator('.map-card-account').innerText(), 'Unavailable')
    assert.equal(await root.locator('.map-card-label').innerText(), 'Teal')
    assert.equal(await root.getAttribute('data-stripe'), 'Teal')
    assert.ok(await root.locator('.map-card-pause').isVisible())
    assert.ok(
      await root.evaluate(
        (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1,
      ),
    )
  }
  await button('Close card settings').tap()
  await button('Done').tap()
  await node.locator('.map-card-chat').tap()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: 'Atlas' }])
})

test('batch color changes preserve mixed emphasis and ignore unknown local style values', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, key, load, dialog, button, field, card, saved, open } = app
  const entries = [
    { id: 'Nova', emphasis: 'fill', color: 'Rose', avatars: false },
    { id: 'Fern', avatar: 'Cat', emphasis: '__proto__', color: 'url(unknown)', model: false },
  ]
  await page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, entries])
  await load()
  assert.equal(await card('Fern').getAttribute('data-emphasis'), null)
  await open('Nova')
  await button('Edit multiple cards').click()
  await dialog.getByRole('checkbox', { name: 'Fern' }).check()
  assert.equal(await field('Emphasis').locator('option:checked').innerText(), 'Keep mixed values')
  await field('Card color').selectOption('Blue')
  assert.equal(await field('Avatar style').count(), 0)
  assert.match(await dialog.getByRole('status').innerText(), /Card color · Blue/)
  assert.deepEqual(await saved(), entries)
  await button('Apply changes').click()
  assert.equal(await card('Nova').getAttribute('data-emphasis'), 'fill')
  assert.equal(await card('Nova').locator('canvas').count(), 0)
  assert.equal(await card('Fern').getAttribute('data-emphasis'), 'stripe')
  assert.deepEqual(await saved(), [
    { ...entries[0], color: 'Blue' },
    { id: 'Fern', color: 'Blue', model: false },
  ])
})
