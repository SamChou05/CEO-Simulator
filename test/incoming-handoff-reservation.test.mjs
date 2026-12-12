import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Incoming context reserves the exact handoff for its recipient task only', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 640 })
  const message = {
    id: 'handoff',
    kind: 'handoff',
    from: 'Aya',
    to: 'Rae',
    task: 'source',
    text: 'API ready for review',
    remaining: 'Verify the response',
    files: 'src/api.ts',
    state: 'sent',
    defer: true,
    at: 10,
  }
  const task = {
    id: 'other',
    title: 'Review ' + 'long-name-'.repeat(9) + ' ✓',
    worker: 'Rae',
    status: 'queued',
    at: 11,
    deps: [],
  }
  const project = {
    id: 'web',
    name: 'Web',
    cwd: '/fixture/web',
    branch: 'main',
    workers: ['Aya', 'Rae'].map((name, skin) => ({ id: name, name, role: 'Engineer', chat: [], skin })),
    messages: [message],
    tasks: [{ ...task, id: message.task, worker: 'Aya', title: 'Build API', status: 'done' }, task],
    notes: [],
    events: [],
    issues: [],
    brief: {},
  }
  const assigned = { ...task, id: 'assigned', evidence: reviewHandoff(project, message).evidence }
  const tasks = [...project.tasks, assigned]
  const incoming = { kind: 'incoming', worker: message.to, tab: 'task' }
  const link = page.getByTitle('Inspect incoming context')
  const order = page.getByRole('region', { name: 'Delivery order' })
  const held = page.getByRole('region', { name: 'Reserved or failed' })
  const target = held.getByRole('button', { name: 'Open task ' + assigned.title, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))

  // A second tab can assign the handoff without mutating the messages.
  // Keep the same message and worker objects across the refresh.
  await page.evaluate((p) => {
    const panel = { kind: 'task', worker: 'Rae' }
    window.changeTasks = (tasks) => window.show([{ ...p, tasks }, panel])
    window.changeTasks(p.tasks)
  }, project)
  assert.match(await link.innerText(), /Next task or resume/)
  await page.evaluate((tasks) => window.changeTasks(tasks), tasks)
  assert.match(await link.innerText(), /1 handoff reserved for a task/)
  await link.press('Enter')
  assert.deepEqual(await events(), [incoming])

  const show = (messages, rows = tasks) =>
    page.evaluate((args) => window.show(args), [{ ...project, messages, tasks: rows }, incoming])
  await show([message])
  assert.equal(await order.count(), 0)
  assert.doesNotMatch(
    await page.locator('.rd-body').innerText(),
    /next assignment|next non-planning|inspect or dismiss/i,
  )
  assert.match(await held.innerText(), /Source task · Build API/)
  assert.match(await held.innerText(), /Reserved for task/)
  assert.equal(await held.locator('.rd-copy').textContent(), assigned.title)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await target.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: assigned.id }])

  const ready = { ...message, id: 'ready', text: 'Unrelated handoff' }
  const failed = { ...message, id: 'failed', failed: true, text: 'Failed delivery' }
  await show([failed, message, ready])
  assert.match(await order.innerText(), /Unrelated handoff/)
  assert.doesNotMatch(await order.innerText(), /API ready|Failed delivery/)
  assert.match(await held.innerText(), /Failed · Handoff/)
  assert.equal(await held.getByRole('button', { name: /Open task/ }).count(), 1)
  await show([{ ...message, attempt: 'turn' }])
  assert.match(await held.innerText(), /In flight · Handoff/)
  assert.match(await held.innerText(), /Awaiting delivery confirmation/)
  assert.equal(await target.count(), 1)
  await show([{ ...ready, attempt: 'another-turn' }])
  assert.match(await held.innerText(), /In flight · Handoff/)
  assert.equal(await held.getByRole('button', { name: /Open task/ }).count(), 0)

  const onHold = page.getByRole('region', { name: 'Held deliveries' })
  const openTask = page.getByRole('button', { name: /Open task/ })
  // A duplicate ID and two distinct active claims are both ambiguous.
  for (const conflict of [
    { ...task, id: assigned.id },
    { ...assigned, id: 'second-claim' },
  ]) {
    await show([message], [...tasks, conflict])
    assert.equal(await order.count(), 0)
    assert.equal(await openTask.count(), 0)
    await onHold.getByText(/task link is ambiguous/).waitFor()
  }

  // Cancelling before dispatch returns an unclaimed message to the queue.
  const cancelled = [...project.tasks, { ...assigned, status: 'cancelled' }]
  await show([message], cancelled)
  assert.equal(await held.count(), 0)
  assert.match(await order.innerText(), /API ready for review/)
  await order.getByRole('button', { name: 'Inspect or dismiss' }).waitFor()

  // After a restart, Resume can clear the delivery alert and message attempt.
  // The interrupted task still has its original deferred delivery record.
  const attempt = {
    id: 'lost',
    worker: message.to,
    startedAt: 12,
    deferred: [message.id],
    status: 'interrupted',
  }
  const interrupted = [...project.tasks, { ...assigned, status: 'cancelled', attempts: [attempt] }]
  await show([{ ...message, failed: true, attempt: attempt.id }], interrupted)
  assert.match(await onHold.innerText(), /Failed · Handoff/)
  assert.match(await onHold.innerText(), /Review the delivery alert first/)
  assert.doesNotMatch(await onHold.innerText(), /new assignment|dismiss the handoff|Delivering with task/)
  await onHold.getByRole('button', { name: 'Inspect delivery' }).click()
  assert.deepEqual(await events(), [{ kind: 'message', id: message.id }])

  await page.evaluate((rows) => window.changeTasks(rows), interrupted)
  assert.equal(await link.innerText(), '1 handoff on hold')
  await show([message], interrupted)
  assert.equal(await order.count(), 0)
  assert.match(await onHold.innerText(), /Cancelled task/)
  assert.match(await onHold.innerText(), /won’t be sent automatically/)
  assert.match(await onHold.innerText(), /new assignment or dismiss the handoff/)
  assert.doesNotMatch(
    await onHold.innerText(),
    /Reserved for task|next assignment|In flight|Review the delivery alert/,
  )
  await openTask.press('Enter')
  await onHold.getByRole('button', { name: 'Review handoff' }).press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'task', id: assigned.id },
    { kind: 'message', id: message.id },
  ])

  // An explicit new assignment supersedes the cancelled one.
  await show([message], [...interrupted, { ...assigned, id: 'replacement' }])
  await target.press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'replacement' }])
  assert.deepEqual(errors, [])
})
