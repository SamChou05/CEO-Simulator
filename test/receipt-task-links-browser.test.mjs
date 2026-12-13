import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

function exchange() {
  const run = (id, worker, startedAt) => ({
    id,
    worker,
    startedAt,
    turn: 'turn-' + id,
    status: 'completed',
    endedAt: startedAt + 2,
  })
  const task = (id, worker, attempts) => ({
    id,
    worker,
    attempts,
    title: 'Release',
    at: 1,
    status: 'completed',
    deps: [],
  })
  const q = {
    id: 'ask',
    kind: 'question',
    from: 'a',
    to: 'b',
    task: 'request',
    senderAttempt: 'asking',
    text: 'When?',
    at: 3,
    state: 'acted',
    result: 'Tuesday.',
  }
  const reply = {
    id: 'answer',
    kind: 'message',
    from: 'b',
    to: 'a',
    task: 'sender',
    resume: q.task,
    replyTo: q.id,
    text: q.result,
    at: 6,
    state: 'received',
    receivedAt: 8,
    attempt: 'receiving',
  }
  return {
    id: 'p',
    name: 'App',
    issues: [],
    notes: [],
    events: [],
    workers: ['a', 'b', 'c'].map((id, skin) => ({ id, name: 'Dev', role: 'Engineer', skin, chat: [] })),
    messages: [reply, q],
    tasks: [
      task('request', 'c', [run('asking', 'a', 2), run('receiving', 'a', 7), run('new-owner', 'c', 11)]),
      task('sender', 'b', [run('writing', 'b', 5)]),
      task('other', 'b', [run('other-run', 'b', 12)]),
    ],
  }
}

test('a reply links its historical requesting task and separate sender task, never a replacement job', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const show = (p, id = 'answer') => page.evaluate((data) => window.show(data), [p, { kind: 'message', id }])
  const events = () => page.evaluate(() => window.events.splice(0))
  const requesting = page.getByText('Requesting task', { exact: true })
  const sender = page.getByText('Sender’s task', { exact: true })
  const tasks = page.getByRole('button', { name: /Release/ })
  const p = exchange()
  await show(p)
  assert.equal(await tasks.count(), 2)
  assert.ok(await requesting.isVisible())
  assert.ok(await sender.isVisible())
  await tasks.first().press('Enter')
  await tasks.last().press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'task', id: 'request' },
    { kind: 'task', id: 'sender' },
  ])
  await show(p, 'ask')
  await tasks.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'request' }])

  // Both pointers still agree, but the recorded runs belong to another task.
  await show(p)
  await tasks.first().focus()
  await page.keyboard.down('Space')
  const changed = exchange()
  changed.messages[0].resume = changed.messages[1].task = 'other'
  await show(changed)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.equal(await requesting.count(), 0)

  for (const mutate of [
    (p) => (p.messages[1].senderAttempt = 'other-run'),
    (p) => (p.messages[0].attempt = 'other-run'),
    (p) => (p.tasks[0].attempts[1].accountId = 'other'),
    (p) => (p.tasks[0].attempts[0].recovery = { task: 'other' }),
    (p) => p.tasks[0].attempts.push({ ...p.tasks[0].attempts[0] }),
    (p) => (p.tasks[0].at = 10),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => p.workers.push({ ...p.workers[2] }),
  ]) {
    const stale = exchange()
    mutate(stale)
    await show(stale)
    assert.equal(await requesting.count(), 0, String(mutate))
    assert.equal(await sender.count(), 1)
  }

  // The sender link itself can change between keydown and keyup, even
  // when both assigned tasks have the same title and the same owner.
  await show(p)
  await tasks.last().focus()
  await page.keyboard.down('Space')
  const replaced = exchange()
  replaced.messages[0].task = 'other'
  await show(replaced)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  await tasks.last().press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'other' }])

  // An invalid return link must not fall back to an ordinary Related task.
  for (const mutate of [
    (p) => p.messages.pop(),
    (p) => (p.messages[0].resume = 'other'),
    (p) => p.messages.push({ ...p.messages[1] }),
  ]) {
    const stale = exchange()
    mutate(stale)
    await show(stale)
    assert.equal(await tasks.count(), 0)
    assert.ok(await page.getByText('Original question unavailable.').isVisible())
  }
  assert.deepEqual(errors, [])
})
