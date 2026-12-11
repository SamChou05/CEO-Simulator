import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  project.demo = false
  project.workers[0].name = project.workers[3].name = 'Accessibility reviewer for checkout'
  project.workers[4].provider = 'claude'
  await show()
  const node = (id) => page.locator(`.team-map-node[data-worker="${id}"]`)
  const port = (id) => node(id).locator('.map-connect-port')
  const card = (id) => node(id).locator('.map-card-focus')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const pair = page.locator('.map-connect-pair')
  const arrow = page.locator('.map-connect-preview > path[d]')
  async function preview(from, to) {
    await port(to).and(page.locator('[data-hover="true"]')).waitFor()
    await arrow.waitFor()
    await pair.waitFor()
    assert.deepEqual(
      await pair.locator('bdi').allTextContents(),
      await Promise.all([from, to].map((id) => node(id).locator('.map-card-name').getAttribute('title'))),
    )
    assert.ok(
      await pair.evaluate((el) => {
        const bounds = el.parentElement.getBoundingClientRect()
        const r = el.getBoundingClientRect()
        return (
          r.top >= bounds.top &&
          r.left >= bounds.left &&
          r.bottom <= bounds.bottom &&
          r.right <= bounds.right &&
          el.scrollWidth <= el.clientWidth &&
          getComputedStyle(el).pointerEvents === 'none'
        )
      }),
    )
    assert.deepEqual(await opened(), [])
  }
  return { ...app, port, card, node, pair, arrow, preview, opened }
}

test('Map snaps near a port or card in screen pixels, and only opens the previewed address', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, port, card, button, opened, preview, arrow, pair } = app
  for (let i = 0; i < 4; i++) await button('Zoom out').click()
  assert.ok((await port('Atlas').boundingBox()).width >= 24)
  const start = async () => {
    await port('Atlas').hover()
    await page.mouse.down()
    await card('Atlas').hover()
    await arrow.waitFor()
    assert.equal(await pair.count(), 0)
  }
  await start()
  const edge = await card('Fern').boundingBox()
  await page.mouse.move(edge.x + edge.width + 6, edge.y + edge.height / 2)
  await preview('Atlas', 'Fern')
  const path = await arrow.getAttribute('d')
  await page.mouse.move(edge.x + edge.width + 24, edge.y + edge.height / 2)
  await pair.waitFor({ state: 'detached' })
  assert.notEqual(await arrow.getAttribute('d'), path)
  const box = await port('Fern').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y - 8)
  await preview('Atlas', 'Fern')
  assert.equal(await arrow.getAttribute('d'), path)
  await page.mouse.up()
  await arrow.waitFor({ state: 'detached' })
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Atlas', source: 'Fern' }])

  await start()
  await card('Fern').hover()
  await preview('Atlas', 'Fern')
  await card('Pip').hover()
  await pair.waitFor({ state: 'detached' })
  await page.mouse.up()
  assert.deepEqual(await opened(), [])
  await start()
  await card('Fern').hover()
  await preview('Atlas', 'Fern')
  // Move a different card under the pointer without previewing it.
  await page.evaluate(() => {
    const other = document.querySelector('[data-worker="Nova"]')
    const target = document.querySelector('[data-worker="Fern"]')
    other.style.cssText = target.style.cssText
    other.style.zIndex = 1
  })
  await page.mouse.up()
  await pair.waitFor({ state: 'detached' })
  assert.deepEqual(await opened(), [])
})

test('Map previews namesakes on tap and keyboard focus and clears the pair on touch cancellation', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, port, card, button, pair, preview, opened, arrow } = app
  await page.setViewportSize({ width: 320, height: 610 })
  await button('Fit to view').click()
  await port('Atlas').tap()
  await port('Fern').and(page.locator('[data-mode="target"]')).waitFor()
  await card('Fern').hover()
  await preview('Atlas', 'Fern')
  await card('Fern').tap()
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Atlas', source: 'Fern' }])
  await port('Fern').press('Enter')
  await card('Atlas').focus()
  await preview('Fern', 'Atlas')
  await page.keyboard.press('Escape')
  await pair.waitFor({ state: 'detached' })
  await arrow.waitFor({ state: 'detached' })
  const session = await page.context().newCDPSession(page)
  async function touch(type, el) {
    const box = await el?.boundingBox()
    await session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] : [],
    })
  }
  await touch('touchStart', port('Atlas'))
  await touch('touchMove', card('Fern'))
  await preview('Atlas', 'Fern')
  await touch('touchCancel')
  await pair.waitFor({ state: 'detached' })
  await arrow.waitFor({ state: 'detached' })
  assert.deepEqual(await opened(), [])
})
