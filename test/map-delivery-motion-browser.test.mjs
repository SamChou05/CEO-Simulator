// Offline Chromium with simulated receipts and active turns.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

const effects = '.office-traffic, .office-traffic-trail, .office-traffic-arrival, .team-map-delivery'

async function pair(t) {
  const app = await mapBoard(t, { motion: true })
  if (!app) return
  const { page, project: p, button, show } = app
  delete p.demo
  p.workers = ['Rio', 'Scout'].map((id, skin) => ({ id, name: id, skin, role: 'Engineer', chat: [] }))
  p.tasks = []
  p.issues = []
  p.messages = []
  p.events = []
  p.missions = []
  await show()
  await button('Messages').click()
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
  function receive(from, to) {
    const id = 'note' + p.events.length
    const at = now + p.events.length
    p.messages.unshift({
      id,
      from,
      to,
      kind: 'handoff',
      at,
      text: 'Patch ready',
      state: 'received',
      receivedAt: at,
      attempt: id,
    })
    p.events.unshift({ id: 'event' + id, at, ref: id, worker: to, kind: 'message' })
    p.workers.find((w) => w.id === to).run = { key: id, turn: 'turn-' + id, delivery: id }
  }
  const seek = (fraction) =>
    page.locator(effects).evaluateAll((nodes, t) => {
      for (const node of nodes) {
        const [animation] = node.getAnimations()
        animation.pause()
        animation.currentTime = animation.effect.getTiming().duration * t
      }
    }, fraction)
  return { ...app, receive, seek }
}

test('a live delivery passes behind the receipt and lands at the recipient without intercepting clicks', async (t) => {
  const app = await pair(t)
  if (!app) return
  const { page, receive, show, seek, errors } = app
  receive('Rio', 'Scout')
  await show()
  const opacity = (selector) => page.locator(selector).evaluate((el) => Number(getComputedStyle(el).opacity))
  await seek(0.5)
  assert.equal(await opacity('.team-map-delivery'), 1)
  assert.equal(await opacity('.office-traffic-arrival'), 0)
  await seek(0.91)
  assert.ok((await opacity('.office-traffic-arrival')) > 0.4)
  const landing = await page.locator('.office-traffic-arrival').boundingBox()
  const scout = await page.locator('[data-worker="Scout"] .map-card').boundingBox()
  assert.ok(Math.abs(landing.x + landing.width / 2 - scout.x) < 10)
  await seek(0.24)
  const head = await page.locator('.office-traffic').boundingBox()
  await page.mouse.click(head.x + head.width / 2, head.y + head.height / 2)
  await page
    .locator('.team-map-inspector')
    .getByRole('button', { name: /Rio → Scout/ })
    .press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: 'note0' }])
  await page.clock.fastForward(1500)
  await show()
  assert.equal(await page.locator(effects).count(), 0)
  assert.deepEqual(errors, [])
})

test('opposing trails follow their own sender and stay off during replay and reduced motion', async (t) => {
  const app = await pair(t)
  if (!app) return
  const { page, receive, button, show, seek, errors } = app
  await button('Customize map').click()
  await button('Sender').click()
  await button('Close customization').click()
  receive('Rio', 'Scout')
  receive('Scout', 'Rio')
  await show()
  await seek(0.32)
  assert.equal(await page.locator('.team-map-delivery').count(), 0)
  const lanes = await page.locator('.office-traffic-trail').evaluateAll((paths) =>
    paths.map((path) => {
      const ring = path.nextElementSibling
      const arrow = ring.nextElementSibling
      const offset = parseFloat(getComputedStyle(arrow).offsetDistance)
      const dash = -parseFloat(getComputedStyle(path).strokeDashoffset)
      const width = parseFloat(getComputedStyle(path).strokeDasharray)
      const reverse = arrow.style.offsetRotate === 'reverse'
      return {
        color: getComputedStyle(path).stroke,
        arrow: getComputedStyle(arrow).fill,
        arrival: getComputedStyle(ring).stroke,
        destination: getComputedStyle(ring).offsetDistance,
        aligned: Math.abs((reverse ? dash : dash + width) - offset) < 0.01,
      }
    }),
  )
  assert.deepEqual(lanes.map((l) => l.destination).sort(), ['0%', '100%'])
  assert.notEqual(lanes[0].color, lanes[1].color)
  assert.ok(lanes.every((l) => l.aligned && l.color === l.arrow && l.color === l.arrival))
  await button('Replay messages').click()
  await button('Play messages').press('Enter')
  await page.locator('.map-replay-pulse').waitFor({ state: 'attached' })
  receive('Rio', 'Scout')
  await show()
  assert.equal(await page.locator(effects).count(), 0)
  await button('Close replay').click()
  assert.equal(await page.locator(effects).count(), 0)
  receive('Scout', 'Rio')
  await show()
  assert.equal(await page.locator('.office-traffic').count(), 1)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.locator(effects).first().waitFor({ state: 'detached' })
  receive('Rio', 'Scout')
  await show()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await show()
  assert.equal(await page.locator(effects).count(), 0)
  assert.deepEqual(errors, [])
})
