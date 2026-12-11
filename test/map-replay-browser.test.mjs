import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('map replay steps through visible exchanges, preserves the exact cursor and never sends a message', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, show, button, errors } = board
  p.workers = ['Rio', 'Echo', 'Fern'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
  }))
  p.tasks = p.workers.map((w) => ({
    id: 'job' + w.id,
    worker: w.id,
    title: 'Audit',
    status: 'completed',
    at: 1,
    deps: [],
  }))
  p.issues = []
  p.events = []
  p.missions = [{ id: 'audit', goal: 'Audit', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  const message = (at, text, extra) => ({
    id: 'msg' + at,
    at,
    from: 'Rio',
    to: 'Echo',
    task: 'jobRio',
    text,
    state: 'acted',
    kind: 'message',
    ...extra,
  })
  p.messages = [
    message(9, 'Invisible', { task: undefined }),
    message(8, 'Unsent', { dismissed: true }),
    message(7, 'Ambiguous'),
    message(7, 'Same ID'),
    message(6, 'Long text'.repeat(230), { to: 'Fern', kind: 'handoff' }),
    message(5, 'To review', {
      from: 'Echo',
      to: 'Rio',
      task: 'jobEcho',
      completionRule: 'r',
      fromAccount: 'default',
      toAccount: 'default',
      state: 'sent',
      defer: true,
    }),
    message(2, 'Look at this', { createdByUser: true }),
  ]
  const refresh = () => show(p, 'audit')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const player = page.getByRole('group', { name: 'Message replay' })
  const current = player.locator('.map-replay-message')
  const slide = player.getByRole('slider')
  const edge = page.locator('.team-map-link')
  await refresh()
  await button('Messages').click()
  await button('Replay messages').click()
  assert.match(await current.innerText(), /You for Rio → Echo/)
  assert.equal(await slide.getAttribute('max'), '3')
  assert.equal(await slide.inputValue(), '1')
  assert.equal(await edge.count(), 1)
  assert.equal(await button('Connect').count(), 0)
  await button('Next message').click()
  assert.match(await current.innerText(), /Echo → Rio/)
  assert.match(await current.innerText(), /Automatic update/)
  assert.match(await current.innerText(), /Next assignment/)
  assert.ok((await edge.getAttribute('aria-label')).includes('Echo → Rio'))
  p.messages.push(message(3, 'Older backfill'))
  p.messages.unshift(message(11, 'New result'))
  await refresh()
  assert.equal(await slide.inputValue(), '3')
  assert.equal(await slide.getAttribute('max'), '5')
  await edge.click()
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg5' }])
  await slide.press('End')
  await button('Previous message').click()
  assert.match(await current.innerText(), /Rio → Fern/)
  await page.setViewportSize({ width: 320, height: 670 })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  assert.equal(await player.evaluate((el) => el.scrollWidth <= el.clientWidth), true)
  await current.click()
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg6' }])
  await slide.press('Home')
  await button('Play messages').click()
  await button('Pause replay').waitFor()
  await player.getByText('Older backfill').waitFor({ timeout: 6500 })
  await button('Pause replay').click()
  await page.keyboard.press('Escape')
  assert.ok(await button('Replay messages').evaluate((b) => b === document.activeElement))
  assert.deepEqual(await opened(), [])
  await button('Work').click()
  assert.equal(await button('Replay messages').count(), 0)
  await button('Messages').click()
  await button('Focus Echo').click()
  await button('Replay messages').click()
  assert.equal(await slide.getAttribute('max'), '4')
  p.messages.find((m) => m.id === 'msg2').from = 'Fern'
  await refresh()
  await player.getByText(/no longer available/).waitFor()
  assert.equal(await current.count(), 0)
  await button('Close replay').click()
  assert.deepEqual(await opened(), [])
  assert.deepEqual(errors, [])
})

test('replay temporarily fits the team and restores a zoomed and panned workspace on exit', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, button } = board
  const view = page.getByRole('region', { name: 'Map canvas' })
  const scroll = () => view.evaluate((el) => [el.scrollLeft, el.scrollTop])
  for (let i = 0; i < 4; i++) await button('Zoom in').click()
  await view.evaluate((el) => el.scrollTo(135, 116))
  const prior = await scroll()
  assert.deepEqual(prior, [135, 116])
  await button('Replay messages').click()
  await page.waitForFunction(() => {
    const el = document.querySelector('.team-map-viewport')
    return el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
  })
  await view.press('+')
  await button('Close replay').click()
  assert.equal(await button('Reset zoom').innerText(), '140%')
  assert.deepEqual(await scroll(), prior)
})

test('follow starts before the first exchange, tracks the selected agent and freezes for inspection', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, show, button, errors } = board
  p.messages = []
  p.events = []
  p.issues = []
  p.tasks = []
  const player = page.getByRole('group', { name: 'Message replay' })
  const current = player.locator('.map-replay-message')
  const follow = button('Follow latest message')
  const edge = page.locator('.team-map-link')
  const message = (at, from, to, text) => ({
    id: 'm' + at,
    at,
    from,
    to,
    text,
    kind: 'message',
    state: 'received',
  })
  await show()
  await button('Messages').click()
  await button('Focus Nova').click()
  await button('Follow new messages').click()
  await player.getByText(/Waiting for messages/).waitFor()
  p.messages.push(message(1, 'Bolt', 'Pip', 'Different conversation'))
  await show()
  assert.equal(await current.count(), 0)
  p.messages.unshift(message(2, 'Nova', 'Atlas', 'First message'))
  await show()
  assert.equal(await follow.getAttribute('aria-pressed'), 'true')
  assert.match(await current.innerText(), /First message/)
  p.messages.unshift(message(3, 'Atlas', 'Nova', 'An answer'))
  await show()
  assert.match(await current.innerText(), /An answer/)
  assert.match(await edge.getAttribute('aria-label'), /Atlas → Nova/)
  assert.equal(await edge.count(), 1)
  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
  assert.ok(await current.locator('strong').evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await current.focus()
  p.messages.unshift(message(4, 'Nova', 'Fern', 'A follow-up'))
  await show()
  assert.equal(await follow.getAttribute('aria-pressed'), 'false')
  assert.match(await current.innerText(), /An answer/)
  await current.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'message', id: 'm3' }])
  await follow.click()
  assert.match(await current.innerText(), /A follow-up/)
  p.messages.unshift(message(6, 'Bolt', 'Pip', 'More unrelated messages'))
  await show()
  assert.match(await current.innerText(), /A follow-up/)
  await button('Previous message').click()
  assert.equal(await follow.getAttribute('aria-pressed'), 'false')
  assert.match(await current.innerText(), /An answer/)
  await follow.click()
  p.workers = p.workers.filter((w) => w.id !== 'Nova')
  await show()
  await player.getByText(/no longer available/).waitFor()
  assert.equal(await current.count(), 0)
  assert.equal(await edge.count(), 0)
  await button('Close replay').click()
  await button('Replay messages').click()
  await follow.click()
  assert.match(await current.innerText(), /More unrelated messages/)
  p.activityStale = true
  await show()
  await player.getByText(/no longer available/).waitFor()
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('filter replay follows an assignment across pairs and uses the original question for peer replies', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, button, show, errors } = app
  const job = (id, title, worker, at) => ({ id, title, worker, at, status: 'completed', deps: [] })
  const a = job('release-101', 'Checkout rollout', 'Nova', 1)
  const b = job('release-102', 'Checkout rollout', 'Fern', 2)
  const elsewhere = job('private', 'Unrelated task', 'Atlas', 3)
  p.tasks = [a, b, elsewhere]
  p.issues = []
  p.events = []
  p.missions = [{ id: 'audit', goal: 'Audit', at: 1, steps: [a, b].map((t) => ({ task: t.id })) }]
  const msg = (at, from, to, title, text, extra = {}) => ({
    at,
    id: 'm' + at,
    from,
    to,
    task: title.id,
    kind: 'message',
    state: 'received',
    text,
    ...extra,
  })
  p.messages = [
    msg(6, 'Atlas', 'Fern', elsewhere, 'Not visible'),
    msg(5, 'Nova', 'Pip', a, 'Deploy now', { kind: 'handoff' }),
    msg(4, 'Fern', 'Nova', b, 'Question answered', { replyTo: 'm2' }),
    msg(3, 'Fern', 'Pip', b, 'Different job'),
    msg(2, 'Nova', 'Fern', a, 'Can we ship?', { kind: 'question' }),
    msg(1, 'Fern', 'Pip', b, 'First job'),
  ]
  const refresh = () => show(p, 'audit')
  await refresh()
  await button('Messages').click()
  await button('Replay messages').click()
  const player = page.getByRole('group', { name: 'Message replay' })
  const choose = button('Filter replay by task')
  const picker = page.getByRole('dialog', { name: 'Filter replay by task' })
  const input = picker.getByRole('searchbox')
  const slider = player.getByRole('slider')
  const current = player.locator('.map-replay-message')
  assert.equal(await slider.getAttribute('max'), '5')
  await choose.click()
  await input.fill('Unrelated')
  await picker.getByText(/No matching tasks/).waitFor()
  await input.fill('checkout')
  assert.equal(await picker.getByRole('button', { name: /Checkout rollout/ }).count(), 2)
  await input.press('Enter')
  assert.ok(await picker.isVisible())
  await input.fill('release-101')
  await picker.getByText(/3 messages/).waitFor()
  await input.press('Enter')
  assert.equal(await slider.getAttribute('max'), '3')
  assert.match(await current.innerText(), /Can we ship/)
  await button('Next message').click()
  assert.match(await current.innerText(), /Question answered/)
  await button('Follow latest message').click()
  assert.match(await current.innerText(), /Deploy now/)
  p.messages.unshift(msg(7, 'Fern', 'Pip', b, 'Outside task'))
  await refresh()
  assert.match(await current.innerText(), /Deploy now/)
  p.messages.unshift(msg(8, 'Atlas', 'Nova', b, 'Review received', { usageRoot: 'task:' + a.id }))
  await refresh()
  assert.match(await current.innerText(), /Review received/)
  assert.equal(await slider.getAttribute('max'), '4')
  await button('Checkout rollout').click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'task', id: a.id }])
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'false')
  await page.setViewportSize({ width: 320, height: 650 })
  await choose.click()
  await input.press('Escape')
  await picker.waitFor({ state: 'hidden' })
  assert.ok(await player.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Clear task filter').click()
  assert.equal(await slider.getAttribute('max'), '7')
  assert.match(await current.innerText(), /Review received/)
  await choose.click()
  await input.fill('release-101')
  await input.press('Enter')
  a.at = 91
  await refresh()
  await player.getByText(/no longer available/).waitFor()
  assert.equal(await current.count(), 0)
  assert.ok(await button('Task unavailable').isDisabled())
  await button('Clear task filter').click()
  assert.equal(await slider.getAttribute('max'), '7')
  await button('Close replay').click()
  assert.deepEqual(errors, [])
})

test('Map timeline keeps a small DOM, syncs step focus and receipt and restores the prior panel', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  p.messages = Array.from({ length: 1500 }, (_, i) => ({
    id: 'm' + i,
    at: i + 1,
    from: i % 2 ? 'Atlas' : 'Nova',
    to: i % 2 ? 'Nova' : 'Atlas',
    kind: 'message',
    state: 'received',
    text: 'Exchange ' + i,
  })).reverse()
  p.tasks = []
  p.issues = []
  p.events = []
  await show()
  await button('Messages').click()
  await page.locator('.team-map-link').click()
  await button('View conversation').click()
  const history = page.getByRole('region', { name: 'Conversation history' })
  await history.waitFor()
  await button('Replay messages').click()
  const timeline = page.getByRole('region', { name: 'Message timeline' })
  const selected = timeline.locator('button[aria-current="step"]')
  const frame = page.locator('.map-replay-message')
  const steps = timeline.locator('.timeline-step')
  await selected.waitFor()
  assert.equal(await history.count(), 0)
  assert.ok((await steps.count()) <= 24)
  assert.match(await selected.innerText(), /Exchange 0/)
  await steps.nth(3).click()
  assert.match(await frame.innerText(), /Exchange 3/)
  await selected.press('End')
  assert.match(await frame.innerText(), /Exchange 1499/)
  assert.match(await selected.innerText(), /Exchange 1499/)
  assert.ok(
    await selected.evaluate(
      (el) =>
        el === document.activeElement &&
        el.getBoundingClientRect().bottom <= el.closest('ol').getBoundingClientRect().bottom + 1,
    ),
  )
  await selected.press('ArrowUp')
  assert.match(await frame.innerText(), /Exchange 1498/)
  await button('Open selected receipt').click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: 'm1498' }])
  await selected.press('Home')
  assert.match(await frame.innerText(), /Exchange 0/)
  await timeline.getByRole('button', { name: /later/ }).click()
  assert.match(await frame.innerText(), /Exchange 24/)
  await button('Hide timeline').click()
  assert.equal(await timeline.count(), 0)
  await button('Close replay').click()
  await history.waitFor()
  await button('Hide connections').click()
  await button('Replay messages').click()
  await button('Show timeline').click()
  await selected.waitFor()
  await button('Close replay').click()
  await button('Show connections').waitFor()
  await button('Show connections').click()
  await history.waitFor()
  assert.deepEqual(errors, [])
})

test('replay speed controls historical cadence only and allows the final delivery to finish', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, show, load, button, errors } = board
  const speed = page.getByRole('combobox', { name: 'Replay speed' })
  const slider = page.getByRole('slider', { name: 'Message number' })
  const prior = () => page.evaluate(() => localStorage.getItem('relay:map-replay-rate:v1'))
  const two = p.messages.slice(0, 2)
  p.messages = two
  await show()
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Messages').click()
  await button('Replay messages').click()
  assert.equal(await speed.inputValue(), '1')
  await speed.selectOption('4')
  assert.equal(await prior(), '4')
  assert.ok((await slider.boundingBox()).width > 140)
  const player = page.locator('.map-replay')
  assert.ok(await player.evaluate((n) => n.scrollWidth <= n.clientWidth))
  await load()
  p.messages = two
  await show()
  await button('Messages').click()
  await button('Replay messages').click()
  assert.equal(await speed.inputValue(), '4')
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
  await button('Play messages').press('Enter')
  await page.clock.fastForward(790)
  assert.equal(await slider.inputValue(), '1')
  await page.clock.fastForward(10)
  assert.equal(await slider.inputValue(), '2')
  await button('Pause replay').waitFor()
  await page.clock.fastForward(800)
  await button('Play messages').waitFor()
  assert.equal(await slider.inputValue(), '2')
  await speed.selectOption('0.5')
  await button('Play messages').press('Enter')
  await page.clock.fastForward(4000)
  assert.equal(await slider.inputValue(), '1')
  await button('Follow latest message').press('Enter')
  await page.clock.fastForward(8000)
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'true')
  assert.equal(await slider.inputValue(), '2')
  const newest = { ...two[0], id: 'new', at: Date.now() + 1000 }
  p.messages = [newest, ...two]
  await show()
  assert.equal(await slider.inputValue(), '3')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('replay traces only confirmed deliveries, in the recorded direction, respecting reduced motion', async (t) => {
  const board = await mapBoard(t, { motion: true })
  if (!board) return
  const { page, project: p, show, button, errors } = board
  const pulse = page.locator('.map-replay-pulse')
  const slider = page.getByRole('slider', { name: 'Message number' })
  p.messages = [
    { id: 'first', from: 'Atlas', to: 'Nova', state: 'received' },
    { id: 'return', from: 'Nova', to: 'Atlas', state: 'acted' },
    { id: 'pending', from: 'Atlas', to: 'Nova', state: 'sent' },
    { id: 'failed', from: 'Atlas', to: 'Nova', state: 'received', failed: true },
    { id: 'held', from: 'Atlas', to: 'Nova', state: 'received', deliveryHold: 'ambiguous' },
  ]
    .map((m, i) => ({ ...m, kind: 'message', at: 1 + i, text: m.id }))
    .reverse()
  await show()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await button('Messages').click()
  await button('Replay messages').click()
  assert.equal(await pulse.count(), 0)
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 1000)
  await button('Play messages').press('Enter')
  async function trajectory(from, to, duration) {
    await pulse.waitFor({ state: 'attached' })
    const endpoints = await pulse.evaluate((node) => {
      const [play] = node.getAnimations()
      play.pause()
      const duration = play.effect.getTiming().duration
      const point = (time) => {
        play.currentTime = time
        const box = node.getBoundingClientRect()
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      }
      return { start: point(0), end: point(duration), duration }
    })
    assert.equal(endpoints.duration, duration)
    for (const [id, point] of [
      [from, endpoints.start],
      [to, endpoints.end],
    ]) {
      const rect = await page.locator('[data-worker="' + id + '"] .map-card').boundingBox()
      const dx = Math.max(rect.x - point.x, point.x - rect.x - rect.width, 0)
      const dy = Math.max(rect.y - point.y, point.y - rect.y - rect.height, 0)
      assert.ok(Math.hypot(dx, dy) < 18, JSON.stringify({ id, rect, point }))
    }
    assert.equal(await page.locator('.office-traffic').count(), 0)
  }
  await trajectory('Atlas', 'Nova', 3200)
  await page.getByRole('combobox', { name: 'Replay speed' }).selectOption('2')
  await trajectory('Atlas', 'Nova', 1600)
  await page.clock.fastForward(1600)
  await trajectory('Nova', 'Atlas', 1600)
  for (const pos of ['3', '4', '5']) {
    await page.clock.fastForward(1600)
    assert.equal(await slider.inputValue(), pos)
    assert.equal(await pulse.count(), 0)
  }
  await page.clock.fastForward(1600)
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await button('Play messages').press('Enter')
  await pulse.waitFor({ state: 'attached' })
  assert.equal(await pulse.evaluate((el) => getComputedStyle(el).opacity), '0')
  assert.equal(await pulse.evaluate((el) => el.getAnimations().length), 0)
  await button('Pause replay').press('Enter')
  assert.equal(await pulse.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
