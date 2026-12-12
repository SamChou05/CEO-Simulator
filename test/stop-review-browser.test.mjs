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
  function show(live = run, current = issue) {
    return page.evaluate(
      ([p, worker, run, issue]) =>
        window.show([
          {
            ...p,
            workers: [
              { ...worker, run },
              { id: 'peer', name: 'Bo', skin: 1, chat: [] },
            ],
            issues: [issue],
          },
          { kind: 'issue', id: issue.id },
        ]),
      [p, worker, live, current],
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
  const resolution = (answer) => [
    { type: 'resolve', data: { id: issue.id, answer, expectedTurnId: issue.turn } },
  ]
  assert.deepEqual(await calls(), resolution('Retry interrupt'))
  await show({ ...run, checkingStop: true })
  assert.ok(await retry.isDisabled())
  assert.ok(await detach.isDisabled())
  await show()
  await detach.click()
  assert.match(await page.getByRole('alert').innerText(), /Other agents may start/)
  await button('Keep waiting').click()
  assert.deepEqual(await calls(), [])
  await detach.click()
  await show({ ...run, turn: 'turn2' }, { ...issue, turn: 'turn2' })
  assert.equal(await confirm.count(), 0)
  assert.equal(await retry.count(), 1)
  await show({ ...run, stopIssue: 'other' })
  assert.equal(await retry.count(), 0)
  await show()
  await detach.click()
  await confirm.click()
  assert.deepEqual(await calls(), resolution('Detach for review'))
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
  ]
  await show(null, {
    ...issue,
    kind: 'interrupted',
    stop: { kind: 'cancel', questions: ['q', 'stale', 'other'] },
  })
  await page.getByText('Questions on hold (1)').waitFor()
  await page.getByRole('button', { name: /To Bo.*Which path/ }).click()
  assert.deepEqual(await calls(), [{ kind: 'message', id: 'q' }])
  assert.ok(await button('Resume').isVisible())
  assert.deepEqual(errors, [])
})
