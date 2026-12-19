import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

test('Exchange cards open the latest scoped message, including pending receipts, and track Replay by exact identity', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  p.issues = []
  p.events = []
  p.tasks = ['Atlas', 'Nova', 'Pip', 'Fern'].map((worker, i) => ({
    id: 'task' + i,
    title: 'Build ' + i,
    worker,
    at: 1,
    status: 'completed',
    deps: [],
  }))
  p.missions = [
    { id: 'audit', goal: 'Audit', at: 1, steps: p.tasks.slice(0, 3).map((t) => ({ task: t.id })) },
  ]
  const msg = (at, from, to, text, extra = {}) => ({
    id: 'm' + at,
    at,
    from,
    to,
    task: 'task0',
    kind: 'message',
    state: 'received',
    text,
    ...extra,
  })
  p.messages = [
    msg(9, 'Atlas', 'Nova', 'Other scope', { task: 'task3' }),
    msg(8, 'Atlas', 'Nova', 'Dismissed', { dismissed: true }),
    msg(7, 'Nova', 'Atlas', 'Ambiguous A'),
    msg(7, 'Atlas', 'Pip', 'Ambiguous B'),
    msg(6, 'Nova', 'Atlas', 'Cancelled', { state: 'sent', withdrawnAt: 10, defer: true }),
    msg(5, 'Atlas', 'Pip', 'Check the branch', { state: 'sent', defer: true, kind: 'handoff' }),
    msg(4, 'Nova', 'Atlas', 'Ready to merge'),
    msg(3, 'Atlas', 'Nova', 'Latest answer', { state: 'acted', actedAt: 70 }),
    msg(2, 'Nova', 'Atlas', 'Which checkout?', { kind: 'question' }),
  ]
  const refresh = () => show(p, 'audit')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const headings = page.locator('.map-card-exchange')
  const card = (id) => page.locator('[data-worker="' + id + '"] .map-card')
  const exchange = (id) => card(id).locator('.map-card-exchange')
  const preview = () => headings.allInnerTexts()
  await refresh()
  assert.equal(await headings.count(), 0)
  await button('Customize map').click()
  await button('Exchange').click()
  await button('Done').click()
  assert.equal(await headings.count(), 3)
  assert.match(await exchange('Atlas').innerText(), /To Pip.*Deferred.*Check the branch/s)
  assert.match(await exchange('Pip').innerText(), /From Atlas.*Deferred/s)
  assert.match(await exchange('Nova').innerText(), /To Atlas.*Received.*Ready to merge/s)
  assert.doesNotMatch((await preview()).join(''), /Other scope|Dismissed|Ambiguous|Cancelled/)
  await exchange('Pip').press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm5' }])
  await button('Work').click()
  assert.equal(await headings.count(), 0)
  assert.equal(await card('Atlas').locator('.map-card-task').count(), 1)
  await button('Messages').click()
  const filter = page.getByRole('combobox', { name: 'Filter messages' })
  await filter.selectOption('Deferred')
  assert.equal(await headings.count(), 2)
  await filter.selectOption('All')
  await button('Replay messages').click()
  assert.equal(await headings.count(), 2)
  assert.match(await exchange('Atlas').innerText(), /From Nova.*Reply due.*Which checkout/s)
  await button('Next message').click()
  await exchange('Atlas').click()
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm3' }])
  await button('Follow latest message').click()
  p.messages.unshift(msg(10, 'Pip', 'Nova', 'Verify tests', { state: 'sent', failed: true }))
  await refresh()
  assert.equal(await exchange('Atlas').count(), 0)
  assert.match(await exchange('Nova').innerText(), /Failed.*Verify tests/s)
  await exchange('Nova').focus()
  assert.equal(await button('Follow latest message').getAttribute('aria-pressed'), 'false')
  p.messages.unshift(msg(11, 'Atlas', 'Nova', 'More'))
  await refresh()
  await exchange('Nova').press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm10' }])
  await button('Close replay').click()
  await button('Connect').click()
  assert.equal(await headings.count(), 0)
  await button('Cancel').click()
  assert.equal(await headings.count(), 3)
  p.activityStale = true
  await refresh()
  assert.equal(await headings.count(), 0)
  assert.deepEqual(await opened(), [])
  assert.deepEqual(errors, [])
})

test('a changing Exchange button returns focus to its card without activating the next receipt', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  const send = (at) => {
    p.messages.unshift({
      id: 'm' + at,
      at,
      kind: 'message',
      from: 'Atlas',
      to: 'Nova',
      state: 'received',
      text: 'Exchange ' + at,
    })
    return show()
  }
  p.messages = []
  await send(1)
  await button('Customize map').click()
  await button('Exchange').click()
  await button('Done').click()
  const receipt = page.locator('[data-worker="Atlas"] .map-card-exchange')
  const card = button('Focus Atlas')
  const focused = (el) => el.evaluate((node) => node === document.activeElement)
  const opened = () => page.evaluate(() => window.opened.splice(0))
  for (const [i, key] of ['Enter', 'Space'].entries()) {
    await receipt.focus()
    await page.keyboard.down(key)
    await send(i + 2)
    assert.ok(await focused(card))
    await page.keyboard.down(key)
    await page.keyboard.up(key)
    assert.ok(await focused(card))
    assert.equal(await card.getAttribute('aria-pressed'), 'false')
    // Enter invokes the original receipt on keydown. Space would invoke
    // it on keyup, after the original button has disappeared.
    assert.deepEqual(await opened(), key === 'Enter' ? [{ kind: 'message', id: 'm1' }] : [])
  }
  await page.keyboard.press('Tab')
  assert.ok(await focused(receipt))
  await page.keyboard.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'm3' }])
  assert.deepEqual(errors, [])
})

test('Escape after an Exchange refresh keeps a docked draft and clears just the Map selection', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.workers = [ari, scout]
    p.messages = [
      { id: 'old', at: 10, from: ari.id, to: scout.id, kind: 'message', text: 'Review', state: 'received' },
    ]
  })
  if (!app) return
  const { page, p, errors, actions, publish } = app
  const map = page.locator('.team-map')
  const button = (name) => map.getByRole('button', { name, exact: true })
  await button('Messages').click()
  await button('Customize map').click()
  await app.button('Exchange').click()
  await app.button('Done').click()
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('My unsent review')
  const card = button('Focus Ari')
  await card.click()
  await map.locator('[data-worker="a"] .map-card-exchange').focus()
  p.messages.unshift({ ...p.messages[0], id: 'new', at: 20, text: 'Ready' })
  await publish()
  await card.and(page.locator(':focus')).waitFor()
  assert.equal(await card.getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  assert.equal(await card.getAttribute('aria-pressed'), 'false')
  assert.ok(await draft.isVisible())
  assert.equal(await draft.inputValue(), 'My unsent review')
  await draft.focus()
  p.messages.unshift({ ...p.messages[0], id: 'next', at: 30, text: 'Latest' })
  await publish()
  await map.locator('[data-worker="a"] .map-card-exchange').filter({ hasText: 'Latest' }).waitFor()
  assert.ok(await draft.evaluate((el) => el === document.activeElement))
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('Exchange uses a spare second line without displacing account warnings, model settings or checkout', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  const long = 'check-the-entire-long-path-before-applying-the-pending-worktree-changes/'.repeat(3)
  p.messages = [
    { id: 'receipt', at: 20, from: 'Atlas', to: 'Nova', kind: 'message', state: 'received', text: long },
  ]
  await show()
  await button('Customize map').click()
  await button('Exchange').click()
  await button('Done').click()
  const card = page.locator('[data-worker="Atlas"] .map-card')
  const lines = async (expected) => {
    await card.locator('.map-card-exchange').waitFor()
    const metrics = await card.evaluate((el) => {
      const text = el.querySelector('.map-card-exchange > bdi')
      const title = el.querySelector('.map-card-exchange').getBoundingClientRect()
      const owner = el.querySelector('.map-card-head').getBoundingClientRect()
      const footer = el.querySelector('.map-card-checkout').getBoundingClientRect()
      return {
        lines: Math.round(text.offsetHeight / parseFloat(getComputedStyle(text).lineHeight)),
        fits:
          el.scrollWidth <= el.clientWidth + 1 &&
          el.scrollHeight <= el.clientHeight + 1 &&
          owner.top >= title.bottom - 1 &&
          footer.bottom <= el.getBoundingClientRect().bottom + 1,
      }
    })
    assert.deepEqual(metrics, { lines: expected, fits: true })
  }
  await lines(2)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('[data-worker="Atlas"] .map-card[data-compact=true]').waitFor()
  await lines(2)
  await page.setViewportSize({ width: 1200, height: 840 })
  await page.locator('[data-worker="Atlas"] .map-card[data-compact=false]').waitFor()
  p.demo = false
  const worker = p.workers.find((w) => w.id === 'Atlas')
  worker.accountId = 'missing'
  delete worker.run
  delete worker.nextSettings
  await show()
  await card.locator('.map-card-account[data-warning=true]').waitFor()
  await lines(2)
  worker.run = { turn: 'active', settings: { model: 'Alpha', effort: 'high' } }
  await show()
  await card.locator('.model-hint').waitFor()
  await lines(1)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('[data-worker="Atlas"] .map-card[data-compact=true]').waitFor()
  await lines(1)
  assert.deepEqual(errors, [])
})

test('only verified completion text gets a short Rule or One-time heading on Exchange cards', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button, errors } = app
  const title = 'Check how many regression cases passed'
  const task = { id: 'source', worker: 'Atlas', title, status: 'completed', at: 1, deps: [] }
  const address = { from: 'Atlas', to: 'Nova', fromAccount: 'default', toAccount: 'default' }
  const text = 'Automatic update · Completed “' + title + '”\n\nReport\n47 of 50 passed.'
  const m = {
    ...address,
    id: 'receipt',
    task: task.id,
    at: 10,
    kind: 'message',
    state: 'received',
    completionRule: 'route',
    text,
  }
  p.tasks = [task]
  p.messages = [m]
  await show()
  await button('Customize map').click()
  await button('Exchange').click()
  await button('Done').click()
  const card = page.locator('[data-worker="Atlas"] .map-card-exchange')
  const heading = card.locator(':scope > bdi')
  assert.equal(await heading.innerText(), 'Rule · ' + title)
  assert.match(
    await card.getAttribute('aria-description'),
    /Standing rule · Automatic update · Completed .*47 of 50 passed/,
  )
  await card.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'message', id: m.id }])
  m.oneTime = true
  task.completionUpdate = { ...address, id: 'route', mode: 'once', defer: false }
  await show()
  assert.equal(await heading.innerText(), 'One-time · ' + title)
  assert.match(await card.getAttribute('aria-description'), /One-time update · Automatic update/)
  for (const change of [
    { completionRule: 'unrelated' },
    { createdByUser: true },
    { task: 'missing' },
    { toAccount: 'changed' },
  ]) {
    p.messages = [{ ...m, ...change }]
    await show()
    assert.match(await heading.innerText(), /^Automatic update · Completed/)
  }
  p.messages = [m]
  task.title = 'New private task title'
  await show()
  assert.match(await heading.innerText(), /^Automatic update · Completed/)
  assert.doesNotMatch(await card.innerText(), /private task/)
  assert.deepEqual(errors, [])
})
