// Offline, deterministic receipts on the actual Team Map.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

const row = (time, text, more = {}) => ({
  id: 'msg-' + time,
  from: 'Rio',
  to: 'Scout',
  at: 1782716400000 + time * 60_000,
  kind: 'message',
  state: 'acted',
  text,
  ...more,
})
const reply = { from: 'Scout', to: 'Rio' }
async function setup(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, button, show, errors } = app
  p.workers = ['Rio', 'Scout'].map((id, skin) => ({
    id,
    name: id,
    skin,
    chat: [],
    role: skin ? 'Reviewer' : 'Engineer',
  }))
  p.tasks = []
  p.issues = []
  p.events = []
  p.messages = [
    row(6, 'Removed text', { dismissed: true }),
    row(5, 'Corrupted message'),
    row(4, 'Duplicate record', { id: 'msg-5' }),
    row(3, 'Which browser should I check next?', { ...reply, kind: 'question', state: 'received' }),
    row(2, 'The checkout form is ready. Can you verify the focus order?'),
    row(1, 'Drafting a smaller form.'),
  ]
  p.completionRules = [
    {
      id: 'one',
      from: 'Rio',
      to: 'Scout',
      fromAccount: 'default',
      toAccount: 'default',
      defer: true,
      note: 'Hidden note',
    },
  ]
  await show()
  const settings = async () => {
    await button('Customize map').click()
    await page.getByRole('switch', { name: 'Preview messages' }).check()
    await button('Done').click()
  }
  t.after(() => assert.deepEqual(errors, []))
  return { ...app, p, settings, edge: page.locator('.team-map-link'), tip: page.getByRole('tooltip') }
}

test('opt-in previews show the newest verified message in each direction without changing the selected route', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, edge, tip, settings, button, show, p } = app
  assert.ok(await edge.getAttribute('title'))
  await settings()
  await edge.hover()
  await tip.waitFor()
  assert.deepEqual(await tip.locator('p').allTextContents(), [p.messages[4].text, p.messages[3].text])
  assert.match(await tip.innerText(), /Reply pending/)
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')
  assert.equal(await edge.getAttribute('aria-describedby'), await tip.getAttribute('id'))
  await tip.hover()
  p.messages.unshift(row(7, 'Try mobile Safari.'))
  await show()
  await tip.getByText('Try mobile Safari.').waitFor()
  assert.equal(await tip.locator('p').count(), 2)
  await page.keyboard.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')
  await edge.hover()
  await tip.waitFor()
  await show({ ...p, activityStale: true })
  await tip.waitFor({ state: 'hidden' })
  await show()
  await button('Rules 1').click()
  await edge.hover()
  assert.ok(await edge.getAttribute('title'))
  assert.equal(await tip.count(), 0)
  await button('Messages').click()
  await edge.hover()
  await tip.waitFor()
  await edge.click()
  await tip.waitFor({ state: 'hidden' })
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
})

test('keyboard preview respects the message filter and leaves the badge reachable when zoomed or short', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, edge, tip, settings, button, p } = app
  await settings()
  await button('Messages').click()
  await page.getByLabel('Filter messages').selectOption('Unanswered')
  await page.keyboard.press('Tab')
  await edge.focus()
  await tip.waitFor()
  assert.deepEqual(await tip.locator('p').allTextContents(), [p.messages[3].text])
  await edge.press('Escape')
  await tip.waitFor({ state: 'hidden' })
  assert.ok(await edge.evaluate((el) => el === document.activeElement))
  await page.getByLabel('Filter messages').selectOption('All')
  for (const [width, height] of [
    [640, 320],
    [320, 478],
    [1280, 740],
  ]) {
    await page.setViewportSize({ width, height })
    await button('Zoom in').click()
    await page.mouse.move(0, 0)
    await edge.hover()
    await tip.waitFor()
    const box = await tip.boundingBox()
    const badge = await edge.boundingBox()
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1)
    assert.ok(box.y + box.height < badge.y || box.y > badge.y + badge.height)
    await page.mouse.move(0, 0)
    await tip.waitFor({ state: 'hidden' })
  }
  await edge.tap()
  assert.equal(await tip.count(), 0)
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
})
