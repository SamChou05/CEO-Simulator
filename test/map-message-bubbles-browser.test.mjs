// Offline Chromium with the actual map. Record panel requests without sending messages.
import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

const long = 'Review the checkout. '.repeat(65) + 'Keyboard order confirmed.'
const message = (n, text, extra = {}) => ({
  id: 'm' + n,
  at: 1782716400000 + n * 60000,
  from: 'Rio',
  to: 'Scout',
  kind: 'message',
  state: 'acted',
  text,
  ...extra,
})
const reverse = { from: 'Scout', to: 'Rio' }

async function setup(t) {
  const board = await mapBoard(t)
  if (!board) return
  const { project: p, show, page, errors } = board
  p.workers = ['Rio', 'Scout'].map((id, skin) => ({ id, name: id, skin, chat: [], role: 'Developer' }))
  p.tasks = []
  p.issues = []
  p.events = []
  p.completionRules = []
  p.messages = [
    message(9, 'Dismissed', { dismissed: true }),
    message(8, 'Conflicting ID'),
    message(8, 'Duplicate ID'),
    message(7, 'Try Safari.'),
    message(6, 'Which browser?', { ...reverse, kind: 'question', state: 'received' }),
    message(5, 'Try Safari.', reverse),
    message(4, long),
  ]
  await show()
  t.after(() => assert.deepEqual(errors, []))
  const opened = () => page.evaluate(() => window.opened.splice(0))
  return { ...board, p, opened, edge: page.locator('.team-map-link') }
}

test('a map conversation expands full messages and routes replies to the correct agent or question', async (t) => {
  const board = await setup(t)
  if (!board) return
  const { button, edge, page, opened, p, show } = board
  await edge.click()
  await button('View conversation').click()
  const report = page.locator('.pair-entry').filter({ hasText: 'Review the checkout.' })
  assert.doesNotMatch(await report.innerText(), /Keyboard order/)
  await button('Read full').click()
  assert.equal(await report.locator('.pair-text').textContent(), long)
  await button('Show less').click()
  await report.press('Enter')
  await button('Answer question from Scout on behalf of Rio').click()
  await button('Reply to Scout on behalf of Rio').click()
  await page.locator('.pair-reply').last().click()
  assert.deepEqual(await opened(), [
    { kind: 'message', id: 'm4' },
    { kind: 'message', id: 'm6' },
    { kind: 'message', worker: 'Rio', source: 'Scout' },
    { kind: 'message', worker: 'Scout', source: 'Rio' },
  ])
  p.workers[1].provider = 'claude'
  await show()
  assert.equal(await page.locator('.pair-reply').count(), 0)
  assert.equal(await page.locator('.pair-entry').count(), 4)
})

test('preview keeps the exact receipt and canvas position across search, new arrivals and quick replies', async (t) => {
  const board = await setup(t)
  if (!board) return
  const { button, edge, page, opened, p, show } = board
  await button('Customize map').click()
  await page.getByRole('switch', { name: 'Preview messages' }).check()
  await button('Done').click()
  await page.setViewportSize({ width: 390, height: 534 })
  await button('Zoom in').click()
  await button('Zoom in').click()
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  const position = () =>
    canvas.evaluate((el) => [el.scrollLeft, el.scrollTop, el.firstElementChild.style.width])
  await edge.hover()
  await button('View all 4 messages').waitFor()
  const initial = await position()
  assert.ok(initial[0] || initial[1], 'Zoomed canvas should be panned')
  const dialog = page.getByRole('dialog', { name: 'Messages between Rio and Scout' })
  await button('View all 4 messages').click()
  await dialog.waitFor()
  assert.deepEqual(
    await dialog
      .locator('.pair-text')
      .allTextContents()
      .then((rows) => rows.slice(1)),
    ['Try Safari.', 'Which browser?', 'Try Safari.'],
  )
  await page.mouse.move(0, 0)
  await page.keyboard.press('Control+f')
  const search = dialog.getByRole('searchbox')
  await search.fill('Keyboard order')
  await dialog.locator('mark').waitFor()
  p.messages.unshift(...Array.from({ length: 45 }, (_, n) => message(100 - n, 'Keyboard order')))
  await show()
  await search.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm4' }])
  assert.deepEqual(await position(), initial)
  assert.ok(await edge.evaluate((el) => document.activeElement === el))
  await edge.press('ArrowDown')
  assert.equal(await dialog.locator('.pair-entry').count(), 40)
  await dialog.getByRole('button', { name: /Earlier messages/ }).click()
  await dialog.getByRole('button', { name: 'Reply to Scout on behalf of Rio' }).press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', worker: 'Rio', source: 'Scout' }])
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')
  assert.deepEqual(await position(), initial)
  await edge.hover()
  await page.getByRole('tooltip').waitFor()
  await edge.press('ArrowDown')
  await button('Find in conversation').click()
  await search.press('Escape')
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.ok(await edge.evaluate((el) => document.activeElement === el))
  assert.deepEqual(await position(), initial)
  await edge.press('ArrowDown')
  await dialog.waitFor()
  await show({ ...p, activityStale: true })
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await opened(), [])
})
