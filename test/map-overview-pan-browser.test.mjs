import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('an oversized Map can be explored by mouse, keyboard and touch without moving agents', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, project, show, errors } = app
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  const toggle = button('Map overview')
  const pane = button('Pan map')
  const frame = pane.locator('span')
  const stats = () =>
    canvas.evaluate((el) => ({
      left: el.scrollLeft,
      top: el.scrollTop,
      width: el.scrollWidth,
      height: el.scrollHeight,
      maxX: el.scrollWidth - el.clientWidth,
      maxY: el.scrollHeight - el.clientHeight,
    }))
  const closeTo = (actual, expected) =>
    assert.ok(Math.abs(actual - expected) <= 2, actual + ' near ' + expected)
  const tracks = async () => {
    await page.waitForFunction(() => {
      const el = document.querySelector('.team-map-viewport')
      const box = document.querySelector('.map-overview-pan').getBoundingClientRect()
      const frame = document.querySelector('.map-overview-pan span').getBoundingClientRect()
      return (
        Math.abs((frame.left - box.left) / box.width - el.scrollLeft / el.scrollWidth) < 0.002 &&
        Math.abs((frame.top - box.top) / box.height - el.scrollTop / el.scrollHeight) < 0.002 &&
        Math.abs(frame.width / box.width - el.clientWidth / el.scrollWidth) < 0.002 &&
        Math.abs(frame.height / box.height - el.clientHeight / el.scrollHeight) < 0.002
      )
    })
  }
  assert.equal(await toggle.count(), 0)
  project.workers.push(
    ...Array.from({ length: 19 }, (_, i) => ({
      id: 'extra' + i,
      name: 'Editor ' + i,
      role: 'Writer',
      skin: 0,
      chat: [],
    })),
  )
  await show()
  await button('Focus Atlas').click()
  for (let i = 0; i < 5; i++) await button('Zoom in').click()
  await toggle.click()
  assert.equal(await pane.locator('rect').count(), 24)
  assert.equal(await pane.locator('[data-selected=true]').count(), 1)
  await tracks()
  const { width, height, maxX, maxY } = await stats()
  const box = await pane.boundingBox()
  await pane.press('Home')
  await tracks()
  const view = await frame.boundingBox()
  // Grab away from the center of the visible area, preserving the offset.
  const x = view.x + 12,
    y = view.y + 10
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 20, y + 28, { steps: 6 })
  await page.mouse.up()
  closeTo((await stats()).left, (20 / box.width) * width)
  closeTo((await stats()).top, (28 / box.height) * height)
  await tracks()
  await pane.click({ position: { x: box.width - 3, y: box.height - 3 } })
  assert.equal((await stats()).left, maxX)
  assert.equal((await stats()).top, maxY)
  await pane.tap({ position: { x: 4, y: 4 } })
  assert.equal((await stats()).top, 0)
  assert.equal((await stats()).left, 0)
  await pane.press('End')
  assert.equal((await stats()).top, maxY)
  await pane.press('ArrowUp')
  assert.ok((await stats()).top < maxY)
  await pane.press('Enter')
  closeTo((await stats()).left, maxX / 2)
  closeTo((await stats()).top, maxY / 2)
  await canvas.evaluate((el) => el.scrollTo(100, 130))
  await tracks()
  await pane.press('Escape')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.ok(await toggle.evaluate((el) => el === document.activeElement))
  assert.equal(await button('Focus Atlas').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Reset zoom').innerText(), '150%')
  assert.equal(await button('Reset layout').count(), 0)
  await toggle.click()
  await button('Fit to view').click()
  assert.equal(await toggle.count(), 0)
  await button('Reset zoom').click()
  await toggle.click()
  await pane.press('Home')
  await button('Connect from Atlas').dragTo(button('Focus Nova'))
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.deepEqual(await page.evaluate(() => window.opened), [
    { kind: 'message', worker: 'Atlas', source: 'Nova' },
  ])
  await page.setViewportSize({ width: 390, height: 660 })
  await toggle.waitFor({ state: 'hidden' })
  assert.ok(await button('Fit to view').isVisible())
  assert.deepEqual(errors, [])
})
