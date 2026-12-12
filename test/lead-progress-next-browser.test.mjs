import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('a collapsed lead can inspect the next exact blocker without changing delegated work', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'dark'
    document.querySelector('.shade').className = 'shade panel-task'
  })
  const task = (id, status, fields) => ({
    id,
    worker: id,
    status,
    title: 'Review ' + 'results'.repeat(70),
    at: 1,
    deps: [],
    parent: 'lead',
    ...fields,
  })
  const parent = task('lead', 'waiting', {
    title: 'Prepare release',
    parent: undefined,
    deps: ['first', 'second'],
  })
  const first = task('first', 'waiting')
  const second = task('second', 'blocked')
  const request = { id: 'issue', task: 'second', worker: 'second', kind: 'review', title: 'Sign off', at: 3 }
  const question = {
    id: 'question',
    task: 'first',
    kind: 'question',
    from: 'first',
    to: 'lead',
    state: 'received',
    text: 'Which target?',
    at: 2,
  }
  const p = {
    id: 'release',
    name: 'Release',
    cwd: '/fixture',
    branch: 'main',
    workers: ['lead', 'first', 'second'].map((id, skin) => ({
      id,
      skin,
      name: id === 'lead' ? 'Lead' : 'Kim',
      lead: id === 'lead',
      role: 'Developer',
      chat: [],
    })),
    tasks: [parent, first, second],
    issues: [request],
    messages: [question],
    events: [],
    notes: [],
  }
  const show = () => page.evaluate((args) => window.show(args), [p, { kind: 'task', id: 'lead' }])
  const events = () => page.evaluate(() => window.events.splice(0))
  const next = page.locator('.rd-lead-next')
  const summary = page.locator('.rd-lead-progress summary')
  await show()
  assert.match(await next.innerText(), /Review result · Kim · second/)
  assert.match(await summary.innerText(), /1 needs attention/)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await summary.focus()
  await page.keyboard.press('Tab')
  assert.ok(await next.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'issue', id: 'issue' }])

  // An update between keydown and keyup must not change the visit.
  await page.keyboard.down('Space')
  request.closed = 'Reviewed'
  second.status = 'failed'
  await show()
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.ok(await summary.evaluate((el) => el === document.activeElement))
  assert.match(await next.innerText(), /Review failure/)
  await next.press('Space')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'second' }])

  second.status = 'completed'
  await show()
  assert.doesNotMatch(await summary.innerText(), /attention/)
  assert.match(await next.innerText(), /View question · Kim · first/)
  await next.click()
  assert.deepEqual(await events(), [{ kind: 'message', id: question.id }])
  await summary.press('Enter')
  const link = page.locator('.rd-lead-child').getByRole('button', { name: 'View question', exact: true })
  await link.waitFor()
  assert.equal(await next.count(), 0)
  await link.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: question.id }])
  await summary.press('Enter')
  await next.waitFor()
  question.state = 'acted'
  await show()
  assert.equal(await next.count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
