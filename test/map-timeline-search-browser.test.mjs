import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Find on the replay timeline jumps between pairs, freezes Follow and preserves the selected receipt on refresh', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  function send(i, from, to, text) {
    return { id: 'delivery' + i, at: i + 1, from, to, text, kind: 'message', state: 'received' }
  }
  const term = 'build [qa].*'
  p.messages = Array.from({ length: 1500 }, (_, i) => send(i, 'Nova', 'Atlas', 'Message ' + i))
  p.messages[74] = send(
    74,
    'Nova',
    'Fern',
    'The full report. '.repeat(125) + 'Build [QA].* can proceed. ' + term,
  )
  p.messages[1408] = send(1408, 'Pip', 'Atlas', 'Reviews complete for ' + term)
  p.messages.push({ ...send(1500, 'Pip', 'Atlas', term), dismissed: true })
  p.messages.reverse()
  p.tasks = []
  p.events = []
  p.issues = []
  await show()
  const timeline = page.getByRole('region', { name: 'Message timeline' })
  const selected = timeline.locator('button[aria-current="step"]')
  const box = timeline.getByRole('searchbox', { name: 'Find in timeline' })
  const count = timeline.getByRole('status')
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const opened = () => page.evaluate(() => window.opened.splice(0))
  await button('Messages').click()
  await button('Replay messages').click()
  const follow = button('Follow latest message')
  await follow.click()
  await button('Hide timeline').click()
  await page.keyboard.press('ControlOrMeta+f')
  await box.waitFor()
  assert.ok(await focused(box))
  assert.equal(await follow.getAttribute('aria-pressed'), 'false')
  await box.fill(term)
  await selected.locator('mark').waitFor()
  assert.equal(await selected.locator('mark').innerText(), 'Build [QA].*')
  assert.match(await selected.innerText(), /Nova → Fern/)
  assert.equal(await count.innerText(), '1 / 2')
  assert.ok((await timeline.locator('.timeline-step').count()) <= 24)
  await box.press('ArrowUp')
  assert.equal(await count.innerText(), '2 / 2')
  assert.match(await selected.innerText(), /Pip → Atlas/)
  assert.match(await page.locator('.map-replay-message').innerText(), /Reviews complete/)
  p.messages.unshift(send(1501, 'Pip', 'Nova', 'Newest ' + term))
  await show()
  assert.equal(await count.innerText(), '2 / 3')
  await box.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'delivery1408' }])
  await box.press('ArrowDown')
  assert.equal(await count.innerText(), '3 / 3')
  p.messages.shift()
  await show()
  await box.press('Enter')
  assert.deepEqual(await opened(), [])
  await button('Previous match').click()
  assert.equal(await count.innerText(), '2 / 2')
  assert.ok(await focused(box))
  await button('Next match').click()
  assert.equal(await count.innerText(), '1 / 2')
  await box.press('ControlOrMeta+f')
  assert.deepEqual(await box.evaluate((n) => [n.selectionStart, n.selectionEnd]), [0, term.length])
  await box.fill('no such message')
  assert.equal(await count.innerText(), 'No matches')
  await box.press('Enter')
  assert.deepEqual(await opened(), [])
  await box.press('Escape')
  assert.ok(await focused(button('Find in timeline')))
  assert.equal(await timeline.count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await timeline.count(), 0)
  assert.deepEqual(errors, [])
})

test('phone timeline search reads only the filtered assignment in the current mission', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  await page.setViewportSize({ width: 320, height: 650 })
  p.tasks = ['Refine search', 'Accessibility', 'Unrelated'].map((title, i) => ({
    id: 'job' + i,
    title,
    worker: 'Nova',
    at: i + 1,
    status: 'completed',
    deps: [],
  }))
  p.missions = [
    { id: 'audit', goal: 'Audit', at: 1, steps: p.tasks.slice(0, 2).map((t) => ({ task: t.id })) },
  ]
  p.messages = ['Ready for review', 'Screen reader checks', 'Private']
    .map((text, i) => ({
      id: 'note' + i,
      task: p.tasks[i].id,
      at: i + 2,
      from: 'Nova',
      to: 'Pip',
      kind: 'message',
      state: 'received',
      text,
    }))
    .reverse()
  p.issues = []
  p.events = []
  await show(p, 'audit')
  await button('Messages').click()
  await button('Replay messages').click()
  await button('Filter replay by task').click()
  const task = page.getByRole('searchbox', { name: 'Search tasks with messages' })
  await task.fill('job0')
  await task.press('Enter')
  await button('Play messages').press('ControlOrMeta+f')
  const timeline = page.getByRole('region', { name: 'Message timeline' })
  const input = timeline.getByRole('searchbox')
  await input.waitFor()
  for (const text of ['Screen reader checks', 'Private']) {
    await input.fill(text)
    assert.equal(await timeline.getByRole('status').innerText(), 'No matches')
    await input.press('Enter')
  }
  await input.fill('review')
  assert.equal(await timeline.getByRole('status').innerText(), '1 / 1')
  assert.match(await timeline.locator('.timeline-copy').innerText(), /Ready for review/)
  assert.ok(await timeline.evaluate((n) => n.clientWidth === n.scrollWidth))
  assert.ok((await input.boundingBox()).width > 95)
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: 'note0' }])
  await button('Close search').click()
  await button('Clear task filter').click()
  await button('Find in timeline').click()
  await input.fill('screen reader')
  assert.equal(await timeline.getByRole('status').innerText(), '1 / 1')
  await input.fill('Private')
  assert.equal(await timeline.getByRole('status').innerText(), 'No matches')
  await input.press('Escape')
  await page.keyboard.press('Escape')
  await button('Replay messages').waitFor()
  assert.deepEqual(errors, [])
})
