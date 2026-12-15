import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Compact cards fit more agents, retain hand placement and allow dragging and wiring at zoom', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, load, button, errors } = app
  project.workers.push(
    ...Array.from({ length: 35 }, (_, i) => ({
      id: 'worker' + i,
      name: 'Editor ' + i,
      role: 'Reviewer',
      skin: i % 8,
      chat: [],
    })),
  )
  await show()
  const compact = page.getByRole('switch', { name: 'Compact cards' })
  const toggle = async () => {
    await button('Customize map').click()
    await compact.click()
    await button('Done').click()
  }
  const card = () => page.locator('[data-worker="Atlas"] .map-card').boundingBox()
  const stage = page.locator('.team-map-stage')
  const height = () => stage.evaluate((el) => el.offsetHeight)
  const original = await height()
  await button('Move Atlas').press('ArrowRight')
  const moved = await card()
  await toggle()
  assert.equal((await card()).width, 176)
  // A free arrangement with fourteen rows still requires its original space.
  assert.equal(await height(), original)
  await toggle()
  assert.deepEqual(await card(), moved)
  await button('Reset layout').click()
  await toggle()
  assert.ok((await height()) < original * 0.7)
  assert.equal((await card()).height, 130)
  await button('Zoom in').click()
  await load()
  assert.equal(await button('Reset zoom').textContent(), '110%')
  const before = await card()
  assert.ok(Math.abs(before.width - 176 * 1.1) < 0.1)
  const grip = await button('Move Atlas').boundingBox()
  const x = grip.x + grip.width / 2,
    y = grip.y + grip.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 16, y + 11, { steps: 5 })
  await page.mouse.up()
  const after = await card()
  assert.ok(Math.abs(after.x - before.x - 16) < 1)
  assert.ok(Math.abs(after.y - before.y - 11) < 1)
  await button('Connect from Atlas').dragTo(button('Focus Bolt'))
  await button('Open Atlas conversation').click()
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', worker: 'Atlas', source: 'Bolt' },
    { kind: 'thread', id: 'Atlas' },
  ])
  await button('Fit to view').click()
  await page.waitForFunction(() => {
    const view = document.querySelector('.team-map-viewport')
    return view.scrollHeight === view.clientHeight && view.scrollWidth === view.clientWidth
  })
  await button('Customize map').click()
  await button('Reset style').click()
  assert.equal(await compact.isChecked(), false)
  await button('Done').click()
  assert.equal(await button('Fit to view').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(errors, [])
})

test('Compact cards keep warnings, assignment and mission labels visible with accessible short-screen controls', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, errors } = app
  project.demo = false
  project.workers[0].accountId = 'missing'
  project.workers[0].queuePaused = true
  project.workers[4].provider = 'claude'
  for (const w of project.workers)
    w.run = {
      task: project.tasks.find((task) => task.worker === w.id)?.id,
      turn: 'running',
      settings: { model: 'gpt-5.3-codex', effort: 'high' },
    }
  await show(project, 'audit')
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const card = (id) => page.locator('[data-worker="' + id + '"] .map-card')
  const fits = () =>
    page
      .locator('.map-card-focus')
      .evaluateAll((rows) =>
        rows.every((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1),
      )
  const trigger = button('Customize map')
  await trigger.click()
  await page.getByRole('switch', { name: 'Compact cards' }).check()
  await button('Done').click()
  assert.ok(await fits())
  assert.equal(await card('Atlas').locator('.map-card-task').textContent(), 'Coordinate auth rollout')
  assert.ok(await card('Atlas').locator('.map-card-pause').isVisible())
  assert.ok(await card('Atlas').locator('.model-hint').isVisible())
  assert.match(await card('Nova').innerText(), /Stage 2/)
  assert.match(await card('Bolt').innerText(), /Needs you/)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.addStyleTag({
    content: ':root{font-size:18px} .map-appearance :is(label,button,legend,span){font-size:14px}',
  })
  await trigger.click()
  const dialog = page.getByRole('dialog', { name: 'Customize map' })
  const actions = async () => {
    assert.ok(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    )
    for (const label of ['Close customization', 'Reset style', 'Done']) {
      const box = await button(label).boundingBox()
      assert.ok(box.y >= 0 && box.y + box.height <= 568, label)
    }
  }
  await actions()
  const phone = await card('Atlas').boundingBox()
  await dialog.getByRole('switch', { name: 'Compact cards' }).uncheck()
  assert.deepEqual(await card('Atlas').boundingBox(), phone)
  await button('Agent').click()
  for (const name of ['Account names', 'Branch and checkout'])
    await dialog.getByRole('switch', { name }).uncheck()
  await button('Sand canvas').click()
  assert.ok(await dialog.locator('.map-look-scroll').evaluate((el) => el.scrollTop > 0))
  await actions()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await trigger.evaluate((el) => el === document.activeElement))
  assert.ok(await fits())
  assert.match(await card('Atlas').locator('.map-card-account').innerText(), /Unavailable/)
  assert.match(await card('Pip').locator('.map-card-checkout').innerText(), /Text only/)
  assert.deepEqual(errors, [])
})
