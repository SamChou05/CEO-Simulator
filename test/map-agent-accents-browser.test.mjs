import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

const key = (p) => 'relay:map-accents:v1:' + JSON.stringify([p.id, !!p.demo])

test('map labels follow stable agent IDs across missions, persist locally and clear independently', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, load, show, project, errors } = app
  const saved = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key(project))
  const label = page.getByRole('textbox', { name: 'Map label' })
  const chip = (id) => page.locator('[data-worker="' + id + '"] .map-card-label')
  assert.equal(await page.locator('.map-card-label').count(), 0)
  const focus = button('Focus Atlas')
  await focus.click()
  const before = await focus.getAttribute('aria-description')
  await button('Add map label').press('Enter')
  await label.fill('  API team  ')
  await page.getByRole('radio', { name: 'Teal' }).check()
  await label.press('Enter')
  assert.equal(await chip('Atlas').innerText(), 'API team')
  assert.equal(await focus.getAttribute('aria-description'), before + ' · Map label · API team · Teal')
  assert.deepEqual(await saved(), [{ id: 'Atlas', color: 'Teal', label: 'API team' }])
  await button('Edit map label').click()
  await label.fill('Changed')
  await label.press('Escape')
  assert.equal(await chip('Atlas').innerText(), 'API team')
  assert.ok(await button('Edit map label').evaluate((el) => el === document.activeElement))

  await button('Focus Nova').click()
  await button('Add map label').click()
  await page.getByRole('radio', { name: 'Rose' }).check()
  await button('Save label').click()
  assert.equal(await chip('Nova').innerText(), 'Rose')
  await load()
  const renamed = structuredClone(project)
  renamed.workers[0].name = 'Renamed'
  await show(renamed, 'audit')
  assert.equal(await chip('Atlas').innerText(), 'API team')
  assert.match(await button('Focus Renamed').getAttribute('title'), /API team/)
  await show({ ...project, id: 'other' })
  assert.equal(await page.locator('.map-card-label').count(), 0)
  await show({ ...project, demo: false })
  assert.equal(await page.locator('.map-card-label').count(), 0)
  const ambiguous = structuredClone(project)
  ambiguous.workers.push({ ...ambiguous.workers[0], archived: true })
  await show(ambiguous)
  assert.equal(await chip('Atlas').count(), 0)
  assert.equal(await chip('Nova').innerText(), 'Rose')

  await show()
  await focus.click()
  await button('Edit map label').click()
  await button('Remove label').click()
  assert.equal(await chip('Atlas').count(), 0)
  assert.deepEqual(await saved(), [{ id: 'Nova', color: 'Rose' }])
  await button('Focus Nova').click()
  await button('Edit map label').click()
  await button('Remove label').click()
  assert.equal(await saved(), null)
  await page.evaluate(
    (k) =>
      localStorage.setItem(
        k,
        JSON.stringify([
          { id: 'Atlas', color: 'Teal' },
          { id: 'Atlas', color: 'Blue' },
          { id: 'Nova', color: '__proto__' },
          { id: 'Pip', color: 'Blue', label: 'x'.repeat(21) },
        ]),
      ),
    key(project),
  )
  await load()
  assert.equal(await page.locator('.map-card-label').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('compact map labels leave space for IDs, account warnings, checkout and chat', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project, show, errors } = app
  project.demo = false
  const [atlas, nova] = project.workers
  atlas.name = nova.name = 'The same extended agent name'
  atlas.queuePaused = true
  atlas.accountId = 'unavailable'
  atlas.run = {
    task: project.tasks.find((task) => task.worker === atlas.id).id,
    turn: 'turn',
    settings: { model: 'gpt-5.3-codex', effort: 'high' },
  }
  await show()
  await page.setViewportSize({ width: 320, height: 680 })
  const card = page.locator('[data-worker="Atlas"] .map-card[data-compact="true"]')
  await card.locator('.map-card-focus').tap()
  await button('Add map label').tap()
  await page.getByRole('textbox', { name: 'Map label' }).fill('Extra long team name')
  await button('Save label').tap()
  assert.equal(await card.locator('.map-card-label').innerText(), 'Extra long team name')
  assert.equal(await card.locator('.map-card-account').innerText(), 'Unavailable')
  assert.ok(await card.locator('.map-card-id').isVisible())
  assert.ok(await card.locator('.map-card-pause').isVisible())
  assert.ok(await card.locator('.model-hint').isVisible())
  const fits = () =>
    card.evaluate((el) => {
      const box = (selector) => el.querySelector(selector).getBoundingClientRect()
      const root = box('.map-card-focus'),
        label = box('.map-card-label'),
        chat = box('.map-card-chat')
      const branch = el.querySelector('.map-card-checkout > span')?.getBoundingClientRect()
      return (
        label.left >= root.left &&
        label.right <= chat.left &&
        label.bottom <= root.bottom &&
        (!branch || label.bottom <= branch.top + 1) &&
        box('.model-hint').bottom <= label.top &&
        el.scrollHeight <= el.clientHeight + 1
      )
    })
  assert.ok(await fits())
  await button('Customize map').click()
  await page.getByRole('switch', { name: 'Branch and checkout' }).uncheck()
  await button('Done').click()
  assert.equal(await card.locator('.map-card-checkout').count(), 0)
  assert.ok(await fits())
  await card.locator('.map-card-chat').tap()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'thread', id: atlas.id }])
  assert.deepEqual(errors, [])
})
