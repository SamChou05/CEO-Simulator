import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Map zoom preserves drag and connection coordinates, and remembers each project and mission', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, load, button, errors } = app
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  const zoom = () => button('Reset zoom').textContent()
  const card = () => page.locator('[data-worker="Atlas"] .map-card').boundingBox()
  const original = await card()
  assert.equal(await zoom(), '100%')
  await button('Zoom in').click()
  await canvas.press('=')
  assert.equal(await zoom(), '120%')
  const enlarged = await card()
  assert.ok(Math.abs(enlarged.width - original.width * 1.2) < 0.1)
  const grip = await button('Move Atlas').boundingBox()
  const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y + 24, { steps: 5 })
  await page.mouse.up()
  const moved = await card()
  assert.ok(Math.abs(moved.x - enlarged.x - 60) < 1)
  assert.ok(Math.abs(moved.y - enlarged.y - 24) < 1)
  await button('Connect from Atlas').dragTo(button('Focus Bolt'))
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
    { kind: 'message', worker: 'Atlas', source: 'Bolt' },
  ])
  await load()
  assert.equal(await zoom(), '120%')
  await show(project, 'audit')
  assert.equal(await zoom(), '100%')
  await button('Zoom out').click()
  assert.equal(await zoom(), '90%')
  await show({ ...project, id: 'other' })
  assert.equal(await zoom(), '100%')
  await show()
  assert.equal(await zoom(), '120%')
  await canvas.press('0')
  assert.equal(await zoom(), '100%')
  assert.ok(Math.abs((await card()).x - original.x - 50) < 1)
  await show(project, 'audit')
  assert.equal(await zoom(), '90%')
  await button('Reset zoom').click()
  assert.equal(await zoom(), '100%')
  assert.deepEqual(errors, [])
})

test('Fit shows the whole team and panning stays inside the map on desktop and phone', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, errors } = app
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  const fit = button('Fit to view')
  project.demo = false
  project.completionRules = [{ id: 'review', from: 'Nova', to: 'Bolt', includeResult: true }]
  project.workers.push(
    ...Array.from({ length: 13 }, (_, i) => ({
      id: 'w' + i,
      name: 'Agent ' + i,
      role: 'Reviewer',
      skin: 0,
      chat: [],
    })),
  )
  await show()
  await button('Move Atlas').press('ArrowRight')
  await fit.click()
  const fits = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.team-map-viewport')
      const view = el.getBoundingClientRect()
      return (
        document.documentElement.scrollWidth <= innerWidth &&
        el.scrollHeight === el.clientHeight &&
        el.scrollWidth === el.clientWidth &&
        [...document.querySelectorAll('.team-map-node')].every((card) => {
          const rect = card.getBoundingClientRect()
          return (
            rect.top >= view.top &&
            rect.left >= view.left &&
            rect.right <= view.right &&
            rect.bottom <= view.bottom
          )
        })
      )
    })
  await fits()
  assert.equal(await fit.getAttribute('aria-pressed'), 'true')
  for (const width of [320, 390, 549, 690, 950, 1200]) {
    await page.setViewportSize({ width, height: 720 })
    await fits()
    const bar = page.getByRole('group', { name: 'Map tools' })
    assert.ok(
      await bar.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= 44),
      'toolbar at ' + width,
    )
  }
  await canvas.press('f')
  assert.equal(await fit.getAttribute('aria-pressed'), 'false')
  await button('Zoom in').click()
  await canvas.evaluate((el) => el.scrollTo(0, 0))
  const [x, y] = await canvas.evaluate((el) => {
    const box = el.getBoundingClientRect()
    for (let row = box.top + 110; row < box.bottom; row += 20) {
      for (let col = box.left + 70; col < box.right; col += 20) {
        if (document.elementFromPoint(col, row)?.matches('.team-map-stage')) return [col, row]
      }
    }
    throw new Error('No background to pan')
  })
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 40, y - 80, { steps: 4 })
  await page.mouse.up()
  const scroll = () => canvas.evaluate((el) => [el.scrollLeft, el.scrollTop])
  assert.deepEqual(await scroll(), [40, 80])
  await page.mouse.wheel(0, 90)
  await page.waitForFunction(() => document.querySelector('.team-map-viewport').scrollTop >= 170)
  await canvas.press('ArrowDown')
  await page.waitForFunction(() => document.querySelector('.team-map-viewport').scrollTop > 175)
  await page.setViewportSize({ width: 320, height: 660 })
  await button('Reset zoom').click()
  await canvas.evaluate((el) => el.scrollTo(0, 0))
  const touch = await page.context().newCDPSession(page)
  for (const [index, top] of [410, 380, 340, 300, 260].entries())
    await touch.send('Input.dispatchTouchEvent', {
      type: index ? 'touchMove' : 'touchStart',
      touchPoints: [{ x: 5, y: top }],
    })
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForFunction(() => document.querySelector('.team-map-viewport').scrollTop > 50)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
