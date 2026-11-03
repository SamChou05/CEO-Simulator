import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('receipt starts a scoped Antigravity review only with a selected passage and shows its saved answer', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const result = 'PRIVATE opening. Use a timer. PRIVATE ending.'
  const task = {
    id: 't',
    title: 'Fix',
    result,
    at: 1,
    worker: 'w',
    deps: [],
    status: 'completed',
    attempts: [{ id: 'a', worker: 'w', turn: 'turn', status: 'completed', startedAt: 2, endedAt: 3 }],
  }
  const issue = {
    id: 'i',
    at: 4,
    task: 't',
    worker: 'w',
    title: 'Review',
    kind: 'review',
    result,
    closed: 'Accept result',
    acceptance: { at: 5, attempt: 'a', decisions: [] },
  }
  const p = {
    id: 'p',
    name: 'Timers',
    cwd: '/repo',
    branch: 'main',
    workers: [{ id: 'w', name: 'A', role: 'Builder', chat: [] }],
    tasks: [task],
    issues: [issue],
    events: [],
    notes: [],
    messages: [],
  }
  const profile = { account: 'other', binding: 'link' }
  const show = (antigravity) =>
    page.evaluate(
      ([p, antigravity]) => window.show([p, { kind: 'issue', id: 'i' }, { projects: [p], antigravity }]),
      [p, antigravity],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const label = page.getByText('Second opinion from Antigravity')
  await show()
  assert.equal(await label.count(), 0)
  await show(profile)
  await label.click()
  const send = button('Send to Antigravity')
  assert.ok(await send.isDisabled())
  await page
    .getByLabel('Choose text for an independent review')
    .evaluate((el) => el.setSelectionRange(el.value.indexOf('Use'), el.value.indexOf(' PRIVATE')))
  await button('Use highlighted excerpt').click()
  const question = page.getByLabel('Question for Antigravity')
  await question.fill('password="do-not-send"')
  assert.ok(await send.isDisabled())
  await question.fill('Any risks?')
  await send.click()
  const req = await page.evaluate(() => window.events.shift())
  assert.equal(req.type, 'startAntigravityReview')
  assert.equal(req.data.excerpt, 'Use a timer.')
  assert.equal(req.data.binding, 'link')
  assert.ok(!JSON.stringify(req).includes('PRIVATE'))
  issue.secondOpinion = { id: 'one', attempt: 'a', status: 'running', account: 'other' }
  await show(profile)
  await button('Stop Antigravity review').click()
  const stop = await page.evaluate(() => window.events.shift())
  assert.equal(stop.type, 'stopAntigravityReview')
  assert.equal(stop.data.review, 'one')
  Object.assign(issue.secondOpinion, { status: 'completed', text: 'Test expiry.', question: 'Any risks?' })
  await show()
  await page.getByText('Test expiry.').waitFor()
  assert.equal(await send.count(), 0)
  assert.deepEqual(errors, [])
})
