// Source-bundled offline Chromium. Turn snapshots and receipts are simulated.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

function roster(p, count) {
  delete p.demo
  p.workers = Array.from({ length: count }, (_, i) => ({
    id: 'w' + i,
    name: 'Editor ' + i,
    skin: i % 6,
    role: 'Writer',
    chat: [],
  }))
  p.events = []
  p.tasks = []
  p.issues = []
  p.messages = []
  p.missions = []
  return p.workers
}

test('the overview marks current turns and pans between them without changing focus or layout', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, button, show, load, errors } = app
  const team = roster(p, 30)
  team[1].run = { turn: 'reading', delivery: 'note' }
  team[2].run = { turn: 'closing', finishing: true }
  team[3].run = { turn: 'blocked' }
  p.issues.push({ id: 'approval', worker: 'w3', kind: 'approval', title: 'Confirm' })
  team[4].run = { key: 'starting' }
  team[5].run = { turn: 'ambiguous' }
  team.push({ ...team[5], archived: true })
  team[27].run = { turn: 'writing', task: 'task' }
  p.tasks.push({ id: 'task', status: 'working', title: 'Check the draft', deps: [], at: 1, worker: 'w27' })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await show()
  await button('Focus Editor 0').click()
  await button('Zoom in').click()
  const toggle = button('Live activity')
  const next = button('Next active agent')
  const dots = button('Pan map').locator('.map-overview-hotspot')
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  await button('Map overview').click()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false')
  assert.equal(await dots.count(), 0)
  await toggle.press('Enter')
  assert.equal(await dots.count(), 2)
  assert.equal(await next.innerText(), '2 active')
  assert.equal(await dots.first().evaluate((el) => el.getAnimations().length), 0)
  assert.match(await next.getAttribute('aria-description'), /Editor 1$/)
  await next.press('Enter')
  const top = await canvas.evaluate((el) => el.scrollTop)
  await next.tap()
  assert.ok((await canvas.evaluate((el) => el.scrollTop)) > top + 500)
  assert.equal(await page.locator('.map-overview-panel bdi').innerText(), 'Editor 27')
  assert.equal(await button('Focus Editor 0').getAttribute('aria-pressed'), 'true')
  assert.equal(await button('Reset zoom').innerText(), '110%')
  assert.equal(await button('Reset layout').count(), 0)
  await load()
  await button('Map overview').click()
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true')
  assert.equal(await dots.count(), 2)
  p.tasks[0].status = 'waiting'
  await show()
  assert.equal(await dots.count(), 1)
  await show({ ...p, activityStale: true })
  assert.equal(await dots.count(), 0)
  assert.equal(await next.innerText(), 'Offline')
  assert.ok(await next.isDisabled())
  await show({ ...p, storageHold: { id: 'retry', since: Date.now() } })
  assert.equal(await dots.count(), 0)
  assert.equal(await next.innerText(), 'On hold')
  await show()
  assert.equal(await dots.count(), 1)
  await toggle.click()
  assert.equal(await dots.count(), 0)
  await toggle.press('Escape')
  assert.ok(await button('Map overview').evaluate((el) => el === document.activeElement))
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('new message packets retain their size and lane direction across zoom changes, then expire', async (t) => {
  const app = await mapBoard(t, { motion: true })
  if (!app) return
  const { page, project: p, button, show, errors } = app
  const team = roster(p, 2)
  await show()
  await button('Messages').click()
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
  const receive = (from, to) => {
    const id = 'm' + p.messages.length
    const at = now + p.messages.length
    p.messages.unshift({
      id,
      at,
      from: from.id,
      to: to.id,
      text: 'Draft ready',
      kind: 'message',
      state: 'received',
      attempt: id,
      receivedAt: at,
    })
    p.events.unshift({ id: 'e' + id, kind: 'message', at, worker: to.id, ref: id })
    to.run = { turn: 't' + id, key: id, delivery: id }
  }
  const packets = page.locator('.team-map-lines [data-packets] .office-traffic')
  receive(team[0], team[1])
  receive(team[1], team[0])
  await show()
  assert.equal(await packets.count(), 2)
  const geometry = () =>
    packets.evaluateAll((els) =>
      els.map((el) => {
        const [animation] = el.getAnimations()
        animation.pause()
        function at(fraction) {
          animation.currentTime = animation.effect.getTiming().duration * fraction
          const { x, y, width, height } = el.getBoundingClientRect()
          return { x: x + width / 2, y: y + height / 2, width, height }
        }
        return { start: at(0.2), end: at(0.8), center: at(0.5) }
      }),
    )
  const base = await geometry()
  assert.ok(base[0].center.width >= 22)
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  for (const [key, steps, zoom] of [
    ['-', 5, '50%'],
    ['+', 10, '150%'],
  ]) {
    for (let i = 0; i < steps; i++) await canvas.press(key)
    assert.equal(await button('Reset zoom').innerText(), zoom)
    const [a, b] = await geometry()
    assert.ok(Math.abs(a.center.width - base[0].center.width) < 0.5)
    assert.ok(Math.abs(a.center.y - b.center.y) > a.center.height)
    assert.ok(Math.abs(a.center.x - b.center.x) < 1)
    assert.ok((a.start.x - a.end.x) * (b.start.x - b.end.x) < 0)
  }
  await page.clock.fastForward(1500)
  await show()
  assert.equal(await packets.count(), 0)
  receive(team[0], team[1])
  await show({ ...p, storageHold: { id: 'retry', since: now } })
  assert.equal(await packets.count(), 0)
  await show()
  assert.equal(await packets.count(), 0)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  receive(team[0], team[1])
  await show()
  assert.equal(await packets.count(), 0)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await show()
  assert.equal(await packets.count(), 0)
  assert.deepEqual(errors, [])
})
