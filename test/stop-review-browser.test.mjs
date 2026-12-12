import test from 'node:test'
import assert from 'node:assert/strict'
import { detailsPage } from './helpers/details-page.mjs'

test('the inbox scopes interrupt retries and detach consent to one live turn', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const worker = { id: 'lead', name: 'Hazel', skin: 2, role: 'Lead', chat: [] }
  const issue = {
    id: 'hold',
    turn: 'turn1',
    task: 'goal',
    worker: worker.id,
    kind: 'stop',
    at: 42,
    title: 'Interrupt not confirmed',
    reason: 'Timed out',
  }
  const run = { task: 'goal', stop: 'cancel', turn: 'turn1', stopIssue: issue.id }
  const p = {
    id: 'garden',
    name: 'Garden',
    branch: 'trunk',
    cwd: '/fixture',
    notes: [],
    events: [],
    messages: [],
    tasks: [{ id: 'goal', worker: worker.id, title: 'Fix header', deps: [], status: 'working', at: 10 }],
  }
  function show(live = run, current = issue, related = [], panel = { kind: 'issue', id: current.id }) {
    return page.evaluate(
      ([p, worker, run, issue, related, panel]) =>
        window.show([
          {
            ...p,
            workers: [
              { ...worker, run },
              { id: 'peer', name: 'Bo', skin: 1, chat: [], run: p.reservation },
            ],
            issues: [issue, ...related],
          },
          panel,
        ]),
      [p, worker, live, current, related, panel],
    )
  }
  const calls = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const retry = button('Retry interrupt')
  const detach = button('Detach for review')
  const confirm = button('Confirm detach')
  await show()
  assert.equal(await button('Resume').count(), 0)
  await retry.click()
  await page.getByText(/Request sent/).waitFor()
  const resolution = (answer, expectedStopRevision = 0) => [
    { type: 'resolve', data: { id: issue.id, answer, expectedTurnId: issue.turn, expectedStopRevision } },
  ]
  assert.deepEqual(await calls(), resolution('Retry interrupt'))
  await show({ ...run, checkingStop: true })
  assert.ok(await retry.isDisabled())
  assert.ok(await detach.isDisabled())
  await show()
  await detach.click()
  assert.match(await page.getByRole('alert').innerText(), /Other agents may start/)
  assert.ok(await button('Keep waiting').evaluate((el) => el === document.activeElement))
  await button('Keep waiting').click()
  assert.deepEqual(await calls(), [])
  await detach.click()
  await show({ ...run, turn: 'turn2' }, { ...issue, turn: 'turn2' })
  assert.equal(await confirm.count(), 0)
  assert.equal(await retry.count(), 1)
  await show({ ...run, stopIssue: 'other' })
  assert.equal(await retry.count(), 0)
  await show({ ...run, task: 'other' })
  assert.equal(await retry.count(), 0)
  await show()
  await detach.click()
  // Another tab checks the same turn. A fast check can skip the busy frame.
  const updated = { ...issue, stopRevision: 1 }
  await show(run, updated)
  assert.equal(await confirm.count(), 0)
  await detach.click()
  await show({ ...run, checkingStop: true }, updated)
  await show(run, updated)
  assert.equal(await confirm.count(), 0)
  await detach.click()
  await confirm.click()
  assert.deepEqual(await calls(), resolution('Detach for review', 1))
  await show(null, { ...issue, closed: 'Detached' })
  assert.equal(await retry.count(), 0)
  assert.equal(await confirm.count(), 0)
  const q = {
    id: 'q',
    state: 'sent',
    kind: 'question',
    from: 'lead',
    to: 'peer',
    task: 'goal',
    text: 'Which path?',
    at: 40,
  }
  p.messages = [
    q,
    { ...q, id: 'stale', text: 'Earlier', dismissed: true },
    { ...q, id: 'other', text: 'Other', task: 'other' },
    { ...q, id: 'busy', state: 'received' },
    { ...q, id: 'failed', failed: true },
    { ...q, id: 'attempted', attempt: 'x' },
  ]
  await show()
  await page.getByText('Questions on hold (1)').waitFor()
  // Dedicated delivery reserves a question before the RPC is submitted.
  // The sender may still stop it during that interval, never afterwards.
  p.reservation = { key: 'x', delivery: 'attempted', reservingQuestion: true }
  await show()
  await page.getByText('Questions on hold (2)').waitFor()
  delete p.reservation.reservingQuestion
  await show()
  await page.getByText('Questions on hold (1)').waitFor()
  delete p.reservation
  const taskPanel = { kind: 'task', id: issue.task }
  await show({ ...run, stopIssue: undefined }, issue, [], taskPanel)
  await page.getByText('Waiting for Codex to confirm the stop').waitFor()
  assert.equal(await button('Interrupt').count(), 0)
  await show(run, issue, [], taskPanel)
  await page.getByText('Question on hold for Bo').waitFor()
  assert.equal(await button('Interrupt').count(), 0)
  await button('Review stop').click()
  assert.deepEqual(await calls(), [{ kind: 'issue', id: issue.id }])
  await show(run, issue, [], { kind: 'message', id: q.id })
  await page.getByText(/Delivery is on hold/).waitFor()
  assert.equal(await button('Reply').count(), 0)
  await show(run, { ...issue, id: 'permission', kind: 'permission', request: 7 }, [issue])
  assert.equal(await button('Allow once').count(), 0)
  await button('Review stop').click()
  assert.deepEqual(await calls(), [{ kind: 'issue', id: issue.id }])

  const review = {
    ...issue,
    id: 'recovery',
    kind: 'interrupted',
    stop: { kind: 'cancel', questions: ['q', 'stale', 'other'] },
  }
  const closed = { ...issue, closed: 'Moved to recovery' }
  const attempt = {
    id: 'a',
    worker: worker.id,
    turn: issue.turn,
    status: 'interrupted',
    startedAt: 20,
    endedAt: 42,
    cwd: p.cwd,
  }
  p.tasks[0].status = 'interrupted'
  p.tasks[0].attempts = [attempt]
  await show(null, closed, [review])
  assert.doesNotMatch(await page.locator('.rd-body').innerText(), /Timed out/)
  await button('Open recovery').click()
  assert.deepEqual(await calls(), [{ kind: 'issue', id: review.id }])
  await show(null, closed, [review, { ...review, id: 'duplicate' }])
  assert.equal(await button('Open recovery').count(), 0)
  p.tasks[0].attempts.push({ ...attempt, id: 'b', turn: 'turn2' })
  await show(null, closed, [review])
  assert.equal(await button('Open recovery').count(), 0)
  p.tasks[0].attempts = [attempt]
  await show(null, review)
  await page.getByText(/Dismiss and Resume can both start queued work/).waitFor()
  await page.getByText('Questions on hold (1)').waitFor()
  await page.getByRole('button', { name: /To Bo.*Which path/ }).click()
  assert.deepEqual(await calls(), [{ kind: 'message', id: 'q' }])
  assert.ok(await button('Resume').isVisible())
  assert.deepEqual(errors, [])
})
