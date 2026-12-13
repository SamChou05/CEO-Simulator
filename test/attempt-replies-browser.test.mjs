import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const attempts = ['asked', 'resumed'].map((id, index) => ({
    id,
    worker: 'a',
    turn: id + '-turn',
    startedAt: index * 10 + 1,
    endedAt: index * 10 + 9,
    cwd: '/fixture',
    status: 'completed',
  }))
  const peers = ['b', 'c']
  const [first, second] = attempts
  second.deliveries = ['r-b', 'r-c']
  second.brief = {
    revision: 1,
    decisions: [
      { id: 'before', revision: 2 },
      { id: 'after', revision: 1 },
    ],
  }
  const text = 'Use the old route'
  return {
    id: 'project',
    name: 'Demo project',
    brief: { goals: '', constraints: '', conventions: '' },
    cwd: '/fixture',
    branch: 'main',
    issues: [],
    events: [],
    workers: ['a', ...peers].map((id, skin) => ({
      id,
      name: skin ? 'Alex' : 'Ari',
      role: 'Developer',
      skin,
      chat: [],
    })),
    tasks: [{ id: 'task', title: 'Build', worker: 'a', at: 1, deps: [], status: 'completed', attempts }],
    notes: ['before', 'after'].map((id) => ({
      id,
      at: 5,
      decision: true,
      revision: 2,
      text: 'Updated ' + id,
      updatedAt: id === 'before' ? 8 : 21,
      history: [{ revision: 1, text, at: 5 }],
    })),
    messages: peers.reverse().flatMap((peer) => [
      {
        id: 'r-' + peer,
        kind: 'message',
        from: peer,
        to: 'a',
        text,
        replyTo: 'q-' + peer,
        at: 5,
        state: 'received',
        receivedAt: 12,
        resume: 'task',
        attempt: second.id,
      },
      {
        id: 'q-' + peer,
        kind: 'question',
        from: 'a',
        to: peer,
        text: 'Which route?',
        task: 'task',
        senderAttempt: first.id,
        at: 2,
        state: 'acted',
        result: text,
      },
    ]),
  }
}

test('task runs link exact reply receipts independently of later guidance and list order', async (t) => {
  const browser = await detailsPage(t)
  if (!browser) return
  const { page, errors } = browser
  await page.setViewportSize({ width: 320, height: 700 })
  const show = (p) => page.evaluate((p) => window.show([p, { kind: 'task', id: 'task' }]), p)
  await show(fixture())
  assert.equal(
    await page
      .locator('[data-attempt] button')
      .filter({ hasText: /^Reply/ })
      .count(),
    0,
  )
  await page.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
  const cards = page.locator('[data-attempt]')
  const first = cards.first()
  const links = first.getByRole('button', { name: /^Reply/ })
  assert.match(await first.innerText(), /Run 2 · Ari/)
  assert.match(await cards.last().innerText(), /Run 1 · Ari/)
  assert.equal(
    await cards
      .last()
      .getByRole('button', { name: /^Reply/ })
      .count(),
    0,
  )
  await links.nth(1).waitFor()
  assert.equal(await links.count(), 2)
  for (const [index, id] of ['b', 'c'].entries()) {
    const button = first.getByRole('button', {
      name: 'Reply ' + (index + 1) + ' · Alex (' + id + ') · Received',
      exact: true,
    })
    await button.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: 'r-' + id }])
  }
  await first.locator('summary').filter({ hasText: 'Project brief at dispatch' }).press('Enter')
  const evidence = await first.innerText()
  assert.match(evidence, /v2 · Updated before/)
  assert.match(evidence, /v1 · Since edited · Use the old route/)
  assert.doesNotMatch(evidence, /Updated after/)
  assert.ok(await first.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.locator('.rd-correspondence summary').press('Enter')
  await page.locator('.rd-correspondence button').filter({ hasText: 'To run 2' }).nth(1).waitFor()

  // A retry can remove one current receipt. Never renumber its sibling.
  const retry = fixture()
  Object.assign(retry.messages[2], { state: 'sent', attempt: undefined })
  await show(retry)
  assert.equal(await links.count(), 1)
  assert.equal(await links.innerText(), 'Reply 2 · Alex (c) · Received')
  await links.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: 'r-c' }])

  const missingBatch = fixture()
  delete missingBatch.tasks[0].attempts[1].deliveries
  await show(missingBatch)
  assert.equal(await links.count(), 0)

  const single = fixture()
  single.messages = single.messages.slice(2)
  delete single.tasks[0].attempts[1].deliveries
  await show(single)
  assert.equal(await links.count(), 1)
  await links.press('Space')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: 'r-b' }])

  for (const change of [
    (p) => (p.activityStale = true),
    (p) => p.messages.push({ ...p.messages[0] }),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => (p.messages[0].attempt = 'asked'),
    (p) => (p.messages[0].resume = 'other'),
    (p) => (p.messages[0].state = 'sent'),
    (p) => (p.messages[0].receivedAt = 5),
    (p) => (p.messages[1].task = 'other'),
    (p) => (p.tasks[0].attempts[1].deferred = ['r-b']),
    (p) => (p.tasks[0].attempts[1].deliveries = ['r-b', 'r-b']),
    (p) => (p.tasks[0].attempts[1].turn = 'asked-turn'),
    (p) => (p.messages[1].attempts = [{ ...p.tasks[0].attempts[1] }]),
  ]) {
    const p = structuredClone(single)
    change(p)
    await show(p)
    assert.equal(await cards.getByRole('button', { name: /^Reply/ }).count(), 0, String(change))
  }
  assert.deepEqual(errors, [])
})

test('collapsed long histories retain exact deep link targets without mounting receipt bodies', async (t) => {
  const browser = await detailsPage(t)
  if (!browser) return
  const { page, errors } = browser
  await page.setViewportSize({ width: 320, height: 640 })
  const p = fixture()
  const attempts = p.tasks[0].attempts
  for (let i = 2; i < 102; i++)
    attempts.push({
      ...attempts[0],
      id: 'later' + i,
      turn: 'turn' + i,
      startedAt: i * 10 + 1,
      endedAt: i * 10 + 9,
    })
  const panel = { kind: 'task', id: 'task' }
  const show = (view) =>
    page.evaluate(
      ([p, panel]) => {
        document.querySelector('.shade').className = 'shade panel-task'
        window.show([p, panel, { projects: [p] }])
      },
      [p, view],
    )
  const summary = page.locator('summary').filter({ hasText: 'Run history (102)' })
  const card = page.locator('[data-attempt="resumed"]')
  const link = card.getByRole('button', { name: 'Reply 2 · Alex (c) · Received' })
  await show(panel)
  assert.equal(await page.locator('[data-attempt] > *').count(), 0)
  await summary.press('Enter')
  await link.waitFor()
  await summary.press('Space')
  await page.locator('[data-attempt] > *').first().waitFor({ state: 'detached' })
  await show({ kind: 'brief' })
  const target = {
    ...panel,
    tab: 'attempt',
    worker: 'a',
    source: 'resumed',
    expectedRun: { turn: 'resumed-turn', accountId: 'default' },
  }
  await show(target)
  await link.waitFor()
  assert.ok(
    await card.evaluate((el) => {
      const viewport = el.closest('.rd-body').getBoundingClientRect()
      const rect = el.getBoundingClientRect()
      return document.activeElement === el && rect.top >= viewport.top - 1 && rect.top < viewport.bottom
    }),
  )
  await show(target)
  assert.ok(await card.evaluate((el) => document.activeElement === el))
  attempts[1].turn = 'replacement'
  await show(target)
  await page.getByText('The linked attempt is unavailable.').waitFor()
  assert.equal(await card.isVisible(), false)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
