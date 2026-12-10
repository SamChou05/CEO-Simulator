import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

// Native wheel input on an oversized board, plus synthetic modifier checks
// without asking Chromium to change the browser's own zoom.
async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, errors } = app
  project.workers.push(
    ...Array.from({ length: 35 }, (_, index) => ({
      id: 'worker-' + index,
      name: 'Editor ' + index,
      role: 'Reviewer',
      skin: index % 8,
      chat: [],
    })),
  )
  await show()
  const view = page.getByRole('region', { name: 'Map canvas' })
  const stage = view.locator('.team-map-stage')
  const zoom = () => button('Reset zoom').textContent()
  const scroll = () => view.evaluate((el) => [el.scrollLeft, el.scrollTop])
  async function wheel(delta, point) {
    const initial = await zoom()
    await page.mouse.move(point.x, point.y)
    await page.keyboard.down('Alt')
    await page.mouse.wheel(0, delta)
    await page.keyboard.up('Alt')
    await page.waitForFunction(
      (initial) => document.querySelector('.map-zoom-value').textContent !== initial,
      initial,
    )
  }
  const location = (point) =>
    stage.evaluate((el, { x, y }) => {
      const rect = el.getBoundingClientRect()
      return [
        ((x - rect.left) * el.offsetWidth) / rect.width,
        ((y - rect.top) * el.offsetHeight) / rect.height,
      ]
    }, point)
  t.after(async () => {
    assert.deepEqual(errors, [])
  })
  return { ...app, view, zoom, scroll, wheel, location }
}

function near(actual, expected) {
  for (let i = 0; i < 2; i++) assert.ok(Math.abs(actual[i] - expected[i]) < 1.1, actual + ' vs ' + expected)
}

function simulate(target, options = {}) {
  return target.evaluate((el, options) => {
    const rect = el.getBoundingClientRect()
    const e = new WheelEvent('wheel', {
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
      cancelable: true,
      bubbles: true,
      altKey: true,
      deltaY: -100,
      ...options,
    })
    el.dispatchEvent(e)
    return e.defaultPrevented
  }, options)
}

test('Alt-wheel holds the pointer on a compact 40-agent board despite a distant selected card', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, view, zoom, scroll, wheel, location, load, show, project } = app
  await button('Customize map').click()
  await page.getByRole('switch', { name: 'Compact cards' }).check()
  await button('Done').click()
  assert.match(await button('Reset zoom').getAttribute('title'), /(?:Alt|Option).*scroll/)
  await button('Focus Atlas').click()
  await view.evaluate((el) => el.scrollTo(0, 780))
  const rect = await view.boundingBox()
  const pointer = { x: Math.round(rect.x + rect.width * 0.22), y: Math.round(rect.y + rect.height * 0.76) }
  const before = await location(pointer)
  await wheel(-100, pointer)
  assert.equal(await zoom(), '110%')
  near(await location(pointer), before)
  assert.ok((await scroll())[0] > 0)
  await wheel(100, pointer)
  assert.equal(await zoom(), '100%')
  near(await scroll(), [0, 780])
  await page.mouse.wheel(0, 90)
  await page.waitForFunction(() => document.querySelector('.team-map-viewport').scrollTop > 850)
  assert.equal(await zoom(), '100%')
  await wheel(-100, pointer)
  await load()
  assert.equal(await zoom(), '110%')
  await show(project, 'audit')
  assert.equal(await zoom(), '100%')
  await show()
  assert.equal(await zoom(), '110%')
  await button('Fit to view').click()
  const fit = parseInt(await zoom(), 10)
  const fitted = await location(pointer)
  await wheel(-100, pointer)
  assert.equal(await zoom(), Math.max(20, fit + 10) + '%')
  assert.ok(Math.abs((await location(pointer))[1] - fitted[1]) < 3)
  await view.press('0')
  assert.equal(await zoom(), '100%')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('wheel zoom is local, respects browser gestures, ignores drags, Replay, Sequence and Files', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, view, button, scroll, zoom } = app
  for (const mods of [
    { altKey: false },
    { altKey: false, ctrlKey: true },
    { altKey: false, metaKey: true },
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { deltaX: 150 },
    { deltaY: 0 },
    { cancelable: false },
  ])
    assert.equal(await simulate(view, mods), false)
  assert.equal(await simulate(page.locator('.team-map-inspector')), false)
  assert.equal(await simulate(button('Reset zoom')), false)
  assert.equal(await zoom(), '100%')
  for (const control of ['Move Atlas', 'Connect from Atlas']) {
    const grip = await button(control).boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
    await page.mouse.down()
    await page.mouse.move(grip.x + grip.width / 2 + 12, grip.y + grip.height / 2)
    await simulate(view)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    assert.equal(await zoom(), '100%')
  }
  assert.equal(await simulate(view, { deltaY: -8 }), true)
  assert.equal(await zoom(), '100%')
  assert.equal(await simulate(view, { deltaMode: 1, deltaY: -1 }), true)
  await button('Reset zoom').filter({ hasText: '110%' }).waitFor()
  await view.evaluate((el) => el.scrollTo(36, 508))
  const prior = await scroll()
  await button('Replay messages').click()
  await button('Close replay').waitFor()
  assert.equal(await simulate(view), false)
  await button('Sequence diagram').click()
  assert.equal(await simulate(page.getByRole('region', { name: 'Message sequence' })), false)
  await button('Close replay').click()
  await view.waitFor()
  assert.equal(await zoom(), '110%')
  near(await scroll(), prior)
  await button('Files').click()
  assert.equal(await view.count(), 0)
  assert.equal(await simulate(page.locator('.team-map-board')), false)
  await button('All').click()
  await view.waitFor()
  assert.equal(await zoom(), '110%')
  await simulate(view)
  await button('Reset zoom').filter({ hasText: '120%' }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('fine trackpad deltas share a step, zoom limits hold and a group keeps its own view', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, view, button, scroll, zoom } = app
  const value = button('Reset zoom')
  const reached = (percent) => value.filter({ hasText: percent + '%' }).waitFor()
  await view.evaluate((el) => {
    const bounds = el.getBoundingClientRect()
    for (const deltaY of [-2, -6, -10, -12, -10]) {
      el.dispatchEvent(
        new WheelEvent('wheel', {
          bubbles: true,
          cancelable: true,
          deltaY,
          altKey: true,
          clientX: bounds.left + 96,
          clientY: bounds.top + 82,
        }),
      )
    }
  })
  await reached(110)
  await view.evaluate((el) => el.scrollTo(50, 320))
  const prior = await scroll()
  await view.press('ControlOrMeta+f')
  await page.getByRole('searchbox', { name: /^Search .*agents/ }).fill('Editor')
  await button('Show 35 matches').click()
  await reached(100)
  assert.equal(await view.locator('.team-map-node').count(), 35)
  for (const [key, count, deltaY, limit] of [
    ['=', 9, -100, 200],
    ['-', 7, 100, 20],
  ]) {
    await view.press('0')
    for (let i = 0; i < count; i++) await view.press(key)
    await simulate(view, { deltaY })
    await reached(limit)
    const position = await scroll()
    await simulate(view, { deltaY })
    assert.equal(await zoom(), limit + '%')
    assert.deepEqual(await scroll(), position)
  }
  await button('Show all agents').click()
  await reached(110)
  near(await scroll(), prior)
  await page.setViewportSize({ width: 320, height: 690 })
  await button('Reset zoom').tap()
  assert.equal(await zoom(), '100%')
})
