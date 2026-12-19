import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  const separator = page.getByRole('separator', { name: 'Resize connections' })
  const panel = page.locator('.team-map-inspector')
  const board = page.locator('.team-map-board')
  const look = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:map-appearance:v1')))
  const size = async () => Number(await separator.getAttribute('aria-valuenow'))
  const dock = async (where) => {
    await button('Customize map').click()
    await button(where).click()
    await button('Done').click()
  }
  const drag = async (dx, dy) => {
    const rect = await separator.boundingBox()
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 4 })
  }
  return { ...app, separator, panel, board, size, dock, drag, look }
}

test('Connections docks on each side with independent saved sizes and pointer and keyboard resizing', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, load, separator, panel, board, size, dock, drag, look } = app
  const agent = button('Focus Nova')
  assert.equal((await panel.boundingBox()).x, (await board.boundingBox()).width)
  assert.equal(await size(), 324)
  assert.equal(await separator.getAttribute('aria-orientation'), 'vertical')
  await separator.press('ArrowLeft')
  assert.equal(await size(), 334)
  await agent.click()
  await drag(-51, 0)
  assert.equal(await size(), 385)
  assert.equal((await look()).inspectorWidth, 334)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await size(), 334)
  assert.equal(await agent.getAttribute('aria-pressed'), 'true')
  await drag(-60, 0)
  await page.mouse.up()
  await load()
  assert.equal(await size(), 394)
  await dock('Left')
  assert.equal((await panel.boundingBox()).x, 0)
  assert.equal((await board.boundingBox()).x, 394)
  await separator.press('Shift+ArrowRight')
  assert.equal(await size(), 434)
  await dock('Bottom')
  assert.equal(await separator.getAttribute('aria-orientation'), 'horizontal')
  assert.equal((await panel.boundingBox()).y, (await board.boundingBox()).height)
  assert.equal(await size(), 290)
  await separator.press('ArrowUp')
  assert.equal(await size(), 300)
  await drag(0, 48)
  await page.mouse.up()
  await load()
  assert.equal((await panel.boundingBox()).height, 252)
  await separator.press('Enter')
  assert.equal(await size(), 290)
  assert.equal((await look()).inspectorHeight, undefined)
  await dock('Right')
  assert.equal(await size(), 434)
  await separator.dblclick()
  assert.equal(await size(), 324)
  assert.equal((await look()).inspectorWidth, undefined)
})

test('Narrow drawers and temporary laptop size caps preserve the wide layout across interruptions', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, separator, panel, board, size, dock, drag, look } = app
  await dock('Left')
  await separator.press('End')
  assert.equal(await size(), 560)
  await drag(-180, 0)
  assert.equal(await size(), 380)
  await page.setViewportSize({ width: 900, height: 680 })
  await page.locator('.map-inspector-divider[aria-valuemax="340"]').waitFor()
  await page.mouse.up()
  assert.equal((await board.boundingBox()).width, 560)
  assert.equal((await look()).inspectorWidth, 560)
  await page.setViewportSize({ width: 320, height: 650 })
  await button('Show connections').click()
  assert.equal(await separator.count(), 0)
  assert.equal((await panel.boundingBox()).width, 320)
  assert.equal((await panel.boundingBox()).y, (await board.boundingBox()).height)
  await button('Customize map').click()
  assert.equal(await button('Left').count(), 0)
  await button('Done').click()
  await button('Hide connections').click()
  await button('Focus Nova').click()
  assert.ok(await panel.isVisible())
  await button('Hide connections').click()
  await page.setViewportSize({ width: 1200, height: 840 })
  await separator.waitFor()
  assert.equal((await board.boundingBox()).x, 560)
  await separator.press('Home')
  assert.equal(await size(), 284)
})

test('Connections stays hidden across visits until an explicit selection reveals the panel', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, load, show, button, panel, separator, look } = app
  const agent = button('Focus Nova')
  await agent.click()
  await button('Hide connections').click()
  await load()
  assert.ok(await panel.isHidden())
  assert.equal(await separator.count(), 0)
  await show()
  assert.equal(await button('Show connections').getAttribute('aria-expanded'), 'false')
  assert.equal(await agent.getAttribute('aria-pressed'), 'true')
  await agent.click()
  assert.ok(await panel.isVisible())
  assert.equal(await agent.getAttribute('aria-pressed'), 'true')
  await button('Hide connections').click()
  await page.locator('.team-map-link').first().press('Enter')
  await panel.locator('.mi-row:focus').waitFor()
  assert.equal((await look()).collapsed, false)
  await page.keyboard.press('Escape')
  assert.ok(await page.locator('.team-map-link:focus').isVisible())
})
