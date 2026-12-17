import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Team Map rearranges cards and routes with a pointer, touch or keyboard in offline Chromium', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, load, button, errors } = app
  const grip = button('Move Atlas')
  const reset = button('Reset layout')
  const rect = () => page.locator('[data-worker="Atlas"] > .map-card').boundingBox()
  const routes = () =>
    page.locator('.team-map-hit').evaluateAll((paths) => paths.map((p) => p.getAttribute('d')))
  const original = await rect()
  const originalRoutes = await routes()
  assert.ok(originalRoutes.length)
  const drag = async (dx, dy) => {
    const r = await grip.boundingBox()
    const x = r.x + r.width / 2,
      y = r.y + r.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
  }
  await drag(80, 25)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await rect(), original)
  assert.equal(await reset.count(), 0)
  await drag(80, 25)
  await page.mouse.up()
  await reset.waitFor()
  const moved = await rect()
  assert.equal(moved.x, original.x + 80)
  assert.equal(moved.y, original.y + 25)
  assert.notDeepEqual(await routes(), originalRoutes)
  await grip.press('ArrowLeft')
  assert.equal((await rect()).x, moved.x - 12)
  await grip.press('Shift+ArrowRight')
  const saved = await rect()
  assert.equal(saved.x, moved.x + 36)
  await load()
  assert.deepEqual(await rect(), saved)
  await show({ ...project, id: 'another-project' })
  assert.deepEqual(await rect(), original)
  await show(project, 'audit')
  assert.equal(await reset.count(), 0)
  await show()
  assert.deepEqual(await rect(), saved)
  await reset.click()
  assert.deepEqual(await rect(), original)
  assert.deepEqual(await routes(), originalRoutes)

  const touch = await page.context().newCDPSession(page)
  const r = await grip.boundingBox()
  const from = { x: r.x + r.width / 2, y: r.y + r.height / 2 }
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
  await touch.send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: from.x + 60, y: from.y }],
  })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await reset.waitFor()
  assert.ok(Math.abs((await rect()).x - original.x - 60) < 1)
  await load()
  assert.ok(Math.abs((await rect()).x - original.x - 60) < 1)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
