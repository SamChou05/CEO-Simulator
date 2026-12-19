import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

// Full app, reduced motion, in-memory snapshot. No request should be sent.
test('Map keyboard and drag connections preserve the active control, composer heading and dock', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, actions, errors, publish, first } = app
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const press = (key) => page.keyboard.press(key)
  const focused = (locator) => locator.and(page.locator(':focus')).waitFor()
  const dialog = (name) => page.getByRole('dialog', { name, exact: true })

  await control('All').focus()
  for (const name of ['Work', 'Messages', 'Rules', 'Files']) {
    await press('Tab')
    await focused(control(name))
  }
  await control('Rules').press('Enter')
  await control('Focus Ari').press('Enter')
  await control('Choose recipient').press('Enter')
  await focused(control('Choose recipient Scout Park'))
  assert.ok(await control('Unavailable for connections · Text').isDisabled())
  await press('Enter')
  await dialog('New rule').getByRole('button', { name: 'Save rule' }).waitFor()
  // Rule has a different editor. Its tabs must hand off focus as well as the draft.
  for (const tab of ['Message', 'Question', 'Handoff', 'Rule', 'Message']) {
    await button(tab).press('Enter')
    await focused(dialog('New ' + tab.toLowerCase()).getByRole('button', { name: tab, exact: true }))
  }
  await press('Escape')
  await focused(control('Focus Scout Park'))

  await control('New rule').press('Enter')
  await focused(control('Connect from Ari'))
  await press('Enter')
  await press('Tab')
  await focused(control('Choose recipient Scout Park'))
  await press('Escape')
  await focused(control('New rule'))
  await press('Enter')
  await control('Cancel').press('Space')
  await focused(control('New rule'))
  // A roster change cancels an in-progress connection. It must not steal
  // focus from a modal the user opened over the map.
  await press('Enter')
  await press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await focused(search)
  first.name = 'Updated name'
  await publish()
  await focused(search)
  await press('Escape')
  await control('New rule').waitFor()
  await control('Connect from Ari').dragTo(control('Focus Scout Park'))
  await dialog('New rule').getByRole('button', { name: 'Save rule' }).waitFor()
  await press('Escape')
  await focused(control('Connect from Ari'))

  await control('All').click()
  await control('Open Ari conversation').click()
  const chat = dialog('Thread with Ari')
  await chat.waitFor()
  await control('Focus Scout Park').press('Enter')
  await press('Escape')
  assert.equal(await control('Focus Scout Park').getAttribute('aria-pressed'), 'false')
  await chat.getByRole('textbox', { name: 'Message Ari' }).press('Escape')
  await chat.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('closing a narrow inspector and reaching zoom limits keep keyboard focus on the Map', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'first',
      from: ari.id,
      to: scout.id,
      kind: 'message',
      text: 'Check the latest patch.',
      at: 1,
      state: 'received',
    })
  })
  if (!app) return
  const { page, actions, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const focused = (locator) => locator.and(page.locator(':focus')).waitFor()
  await control('Focus Ari').press('Enter')
  await control('Clear selection').press('Enter')
  await focused(control('Focus Ari'))
  await control('Show connections').press('Enter')
  await map.locator('.mi-row').first().press('Enter')
  await control('Clear selection').press('Escape')
  await focused(control('Show connections'))
  await map.locator('.team-map-link').press('Enter')
  await focused(map.locator('.mi-row').first())
  await page.keyboard.press('Escape')
  await focused(map.locator('.team-map-link'))
  await control('Move Ari').press('ArrowRight')
  await control('Reset layout').press('Enter')
  const canvas = map.getByRole('region', { name: 'Map canvas' })
  await focused(canvas)
  for (let i = 0; i < 5; i++) await page.keyboard.press('=')
  await control('Rules').press('Enter')
  await control('Focus Ari').press('Enter')
  await control('Choose recipient').press('Enter')
  const target = control('Choose recipient Scout Park')
  await focused(target)
  const rect = await target.boundingBox()
  assert.ok(rect.x >= 0 && rect.x + rect.width <= 320)
  await page.keyboard.press('Escape')
  for (const [step, name, limit] of [
    ['=', 'Zoom in', '200%'],
    ['-', 'Zoom out', '20%'],
  ]) {
    await canvas.press('0')
    for (let i = 1; i < (step === '=' ? 10 : 8); i++) await page.keyboard.press(step)
    await control(name).press('Enter')
    await focused(control(name))
    assert.ok(await control(name).isDisabled())
    assert.equal(await control('Reset zoom').textContent(), limit)
  }
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
