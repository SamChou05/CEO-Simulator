import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

function conversation(p) {
  p.workers = ['Nova', 'Rio', 'Scout'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: ['Lead', 'Engineer', 'Reviewer'][skin],
    chat: [],
  }))
  p.tasks = [{ id: 'build', worker: 'Rio', title: 'Simplify sign-in', status: 'completed', at: 1, deps: [] }]
  p.events = []
  p.issues = []
  p.missions = []
  const now = Date.now()
  const send = (n, from, to, text, extra) => ({
    id: 'm' + n,
    at: now - 60000 * (8 - n),
    from,
    to,
    text,
    state: 'acted',
    kind: 'message',
    ...extra,
  })
  p.messages = [
    send(7, 'Rio', 'Scout', 'Ready for a last look at the keyboard flow.', { state: 'sent', defer: true }),
    send(6, 'Scout', 'Nova', 'Sign-in works on mobile. One focus issue left.', { state: 'received' }),
    send(5, 'Scout', 'Rio', 'Could you restore focus when the dialog closes?', {
      kind: 'question',
      state: 'received',
    }),
    send(4, 'Rio', 'Scout', 'Please check the new sign-in flow on mobile.', {
      kind: 'handoff',
      task: 'build',
    }),
    send(3, 'Nova', 'Rio', 'Yes, keep the email link as a fallback.', { replyTo: 'm2', resume: 'build' }),
    send(2, 'Rio', 'Nova', 'Should we keep both sign-in options?', { kind: 'question', task: 'build' }),
    send(1, 'Nova', 'Rio', 'Start with the sign-in dialog.'),
    send(0, 'Scout', 'Rio', 'Discarded note', { dismissed: true }),
  ]
}

test('sequence view keeps replay in sync from the map, the keyboard and incoming messages', async (t) => {
  const board = await mapBoard(t, { motion: true })
  if (!board) return
  const { page, button, project: p, show, errors } = board
  conversation(p)
  await show()
  await button('Messages').click()
  await button('Replay messages').click()
  const toggle = button('Sequence diagram')
  const diagram = page.getByRole('region', { name: 'Message sequence' })
  const steps = diagram.locator('.sequence-row')
  const current = diagram.locator('[aria-current=step]')
  const slider = page.getByRole('slider', { name: 'Message number' })
  await toggle.click()
  await current.waitFor()
  assert.deepEqual(await diagram.locator('.sequence-person').allTextContents(), ['Nova', 'Rio', 'Scout'])
  assert.equal(await steps.count(), 7)
  assert.match(await current.innerText(), /Start with/)
  await steps.nth(1).click()
  assert.equal(await slider.inputValue(), '2')
  assert.match(await current.innerText(), /Question/)
  assert.equal(await current.locator('.sequence-arrow').getAttribute('data-reverse'), 'true')
  await page.keyboard.press('ArrowDown')
  assert.equal(await slider.inputValue(), '3')
  assert.match(await current.innerText(), /Reply/)
  assert.equal(await current.evaluate((el) => el === document.activeElement), true)
  await button('Next message').click()
  assert.match(await current.innerText(), /Handoff/)
  await button('Open receipt for step 4').click()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'message', id: 'm4' }])
  await button('Follow latest message').click()
  assert.match(await current.innerText(), /Next assignment/)
  assert.equal(
    await current.locator('.sequence-arrow').evaluate((el) => getComputedStyle(el).borderTopStyle),
    'dashed',
  )
  p.messages.unshift({
    ...p.messages[0],
    id: 'm8',
    at: Date.now(),
    text: 'All checks passed',
    state: 'received',
  })
  await show()
  assert.match(await current.innerText(), /All checks passed/)
  await current.focus()
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'false')
  await page.keyboard.press('Home')
  assert.equal(await slider.inputValue(), '1')
  await button('Pair only').click()
  assert.equal(await diagram.count(), 0)
  assert.equal(await page.locator('.team-map-link').count(), 1)
  await toggle.click()
  assert.equal(await button('Pair only').getAttribute('aria-pressed'), 'false')
  await page.getByRole('combobox', { name: 'Replay speed' }).selectOption('4')
  await button('Play messages').click()
  await current.getByText(/Should we keep/).waitFor()
  await button('Pause replay').click()
  await button('Close replay').click()
  await button('Replay messages').click()
  assert.equal(await diagram.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('a long sequence keeps offscreen endpoints legible, seeks by search and restores the map', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, button, project: p, show, errors } = board
  conversation(p)
  delete p.demo
  p.workers.push(
    ...['Elle', 'Matt', 'Iris', 'Kavi', 'Jules', 'Nick', 'Opal', 'Vera'].map((name, i) => ({
      id: name,
      name,
      skin: i,
      role: 'Engineer',
      chat: [],
    })),
  )
  p.messages = Array.from({ length: 1500 }, (_, i) => ({
    id: 'peer-' + i,
    from: 'Nova',
    to: p.workers[1 + (i % 10)].id,
    kind: 'message',
    at: i + 5,
    state: 'received',
    text: i === 1209 ? 'Review the keyboard flow' : i === 2 ? 'a'.repeat(2000) : 'Check number ' + i,
    ...(i === 8 ? { state: 'sent', failed: true } : {}),
  }))
  const view = page.getByRole('region', { name: 'Map canvas' })
  await show()
  await button('Messages').click()
  await button('Zoom in').click()
  await view.evaluate((el) => el.scrollTo(100, 90))
  const pan = () => view.evaluate((el) => [el.scrollLeft, el.scrollTop])
  const before = await pan()
  await button('Replay messages').click()
  await button('Sequence diagram').click()
  const diagram = page.getByRole('region', { name: 'Message sequence' })
  const current = diagram.locator('[aria-current=step]')
  const steps = diagram.locator('.sequence-row')
  assert.ok((await steps.count()) < 40)
  assert.equal(await steps.nth(8).locator('.sequence-arrow').getAttribute('data-state'), 'failed')
  await current.focus()
  await page.keyboard.press('End')
  assert.match(await current.innerText(), /Check number 1499/)
  const visible = () =>
    page.waitForFunction(() => {
      const el = document.querySelector('.sequence-row[aria-current=step]')
      if (!el) return false
      const box = el.closest('section').getBoundingClientRect()
      const item = el.querySelector('.sequence-copy').getBoundingClientRect()
      return (
        item.y >= box.y + 55 &&
        item.bottom <= box.bottom &&
        item.left > box.left + 34 &&
        item.right <= box.right
      )
    })
  await visible()
  await page.keyboard.press('Control+f')
  const search = page.getByRole('searchbox', { name: 'Find in timeline' })
  await search.fill('keyboard flow')
  await current.getByText('Review the keyboard flow').waitFor()
  await search.press('Escape')
  await current.focus()
  await page.keyboard.press('PageUp')
  assert.doesNotMatch(await current.innerText(), /keyboard flow/)
  await page.keyboard.press('End')
  await page.setViewportSize({ width: 320, height: 640 })
  await visible()
  await current.locator('.sequence-route').getByText('Nova → Vera').waitFor()
  await button('Open receipt for step 1500').tap()
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [{ kind: 'message', id: 'peer-1499' }])
  await current.focus()
  await page.keyboard.press('Home')
  await visible()
  await diagram.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await diagram.getByText('Check number 1499').waitFor()
  await diagram.getByText('Check number 1498').tap()
  await visible()
  assert.match(await current.innerText(), /Check number 1498/)
  assert.ok((await steps.count()) < 40)
  await page.setViewportSize({ width: 1200, height: 840 })
  await visible()
  await button('Close replay').click()
  await view.waitFor()
  assert.deepEqual(await pan(), before)
  assert.deepEqual(errors, [])
})

test('sequence scopes task history and keeps all replay controls reachable on short screens', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, button, project: p, show, errors } = board
  conversation(p)
  delete p.demo
  p.workers[0].name = p.workers[1].name = 'Alexandria the engineer'
  await show()
  await button('Messages').click()
  await button('Replay messages').click()
  await button('Sequence diagram').click()
  await button('Filter replay by task').click()
  await page.getByRole('dialog').getByText('Simplify sign-in').click()
  const diagram = page.getByRole('region', { name: 'Message sequence' })
  assert.equal(await diagram.locator('.sequence-row').count(), 3)
  const player = page.getByRole('group', { name: 'Message replay' })
  for (const width of [320, 350, 378, 390, 500, 535, 558, 605, 620, 661, 701, 806, 1190]) {
    await page.setViewportSize({ width, height: width < 400 ? 568 : 445 })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(
      await player.evaluate((el) => {
        const row = el.querySelector('.map-replay-tools')
        const box = el.getBoundingClientRect()
        return (
          el.scrollWidth <= el.clientWidth + 1 &&
          [...row.querySelectorAll(':scope > button,:scope > select,.map-replay-progress input')].every(
            (b) => {
              const r = b.getBoundingClientRect()
              return r.width >= 24 && r.left >= box.left && r.right <= box.right && r.bottom <= box.bottom
            },
          )
        )
      }),
      true,
      'tools at ' + width,
    )
    assert.ok((await diagram.evaluate((el) => el.clientHeight)) >= 140, 'sequence at ' + width)
    assert.deepEqual((await diagram.locator('.map-card-id').allTextContents()).sort(), ['Nova', 'Rio'])
  }
  p.activityStale = true
  await show()
  assert.equal(await diagram.locator('.sequence-row').count(), 0)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
