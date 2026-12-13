import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('a pending receipt distinguishes assignment filters from delivery and reservations', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Guide', '/fixture', 'main')
  project.paused = true
  project.workers = ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    role: 'Editor',
    skin,
    chat: [],
  }))
  const ids = [id(), id(), id()]
  project.tasks = ids.map((key) => ({
    id: key,
    title: 'Check wording',
    worker: 'Ada',
    status: 'failed',
    at: 1,
    deps: [],
    attempts: [{ id: id(), worker: 'Ada', status: 'failed', startedAt: 1, endedAt: 2, turn: id() }],
  }))
  db.save(project)
  const c = new Coordinator(db, Object.assign(new EventEmitter(), { online: false, signedIn: false }))
  const act = (type, fields) => c.action({ type, key: id(), project: project.id, ...fields })
  const view = () => c.snapshot().projects[0]
  const send = (kind, text) => act('message', { kind, from: 'Cam', to: 'Ben', text, defer: true })
  const key = await send('handoff', 'Private handoff')
  const second = await send('message', 'Unrelated message')
  const show = (p = view(), message = key) =>
    page.evaluate((args) => window.show(args), [p, { kind: 'message', id: message }])
  const summary = page.locator('summary').filter({ hasText: /Assignment filters/ })
  const filters = page.locator('details').filter({ has: summary })
  const events = () => page.evaluate(() => window.events.splice(0))
  await show()
  await page.getByText('Ben will get this with the next eligible assignment.').waitFor()
  assert.equal(await summary.count(), 0)

  const choices = [{ onlyDeferred: [key] }, { skipDeferred: true }, { onlyDeferred: [second] }]
  for (const [i, taskId] of ids.entries()) {
    const p = view()
    const task = p.tasks.find((t) => t.id === taskId)
    await act('reassign', {
      id: taskId,
      worker: 'Ben',
      expectedWorker: 'Ada',
      expectedOwner: p.workers[1].missionVersion,
      expectedStatus: task.status,
      expectedTurnId: null,
      expectedAssignmentVersion: task.assignmentVersion,
      moveNote: { attempt: task.attempts[0].id, remaining: 'Private note', ...choices[i] },
    })
  }
  await show()
  await summary.press('Enter')
  assert.match(await filters.innerText(), /another eligible task can receive it first/i)
  assert.doesNotMatch(
    await filters.textContent(),
    /Private handoff|Unrelated message|Private note|Delivered with|Reserved for assignment/,
  )
  assert.equal(await filters.getByRole('button').count(), 3)
  assert.ok(
    await filters.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await page.keyboard.press('Tab')
  assert.ok(
    await filters
      .getByRole('button')
      .first()
      .evaluate((el) => document.activeElement === el),
  )
  assert.deepEqual(await events(), [])
  for (const [i, taskId] of ids.entries()) {
    const link = filters.getByRole('button').filter({ hasText: taskId })
    assert.match(await link.innerText(), i === 0 ? /Selected/ : /Left for later/)
    await link.press('Enter')
    assert.deepEqual(await events(), [{ kind: 'task', id: taskId }])
  }
  await page.getByRole('button', { name: 'Prepare assignment' }).click()
  assert.equal(await summary.count(), 0)
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  assert.equal(await summary.count(), 1)
  await show(view(), second)
  await summary.press('Enter')
  assert.match(await filters.getByRole('button').filter({ hasText: ids[2] }).innerText(), /Selected/)
  assert.match(await filters.getByRole('button').filter({ hasText: ids[0] }).innerText(), /Left for later/)

  await show({ ...view(), activityStale: true })
  assert.equal(await summary.count(), 0)
  assert.ok(await page.getByText(/Assignment filters unavailable/).isVisible())
  assert.equal(await page.getByText(/will get this/).count(), 0)
  await show({ ...view(), demo: true })
  assert.equal(await summary.count(), 0)
  const pending = structuredClone(view())
  pending.messages.find((m) => m.id === key).attempt = 'submitted'
  await show(pending)
  assert.equal(await summary.count(), 0)
  assert.ok(await page.getByText('Waiting for delivery confirmation.').isVisible())

  Object.assign(
    pending.messages.find((m) => m.id === key),
    { state: 'received', receivedAt: Date.now() },
  )
  await show(pending)
  assert.equal(await summary.count(), 0)
  assert.equal(await page.getByText(/will get this/).count(), 0)

  const p = view()
  const { evidence, expectedHandoff } = reviewHandoff(
    p,
    p.messages.find((m) => m.id === key),
  )
  const reserved = await act('task', { worker: 'Ben', title: 'Reserved review', evidence, expectedHandoff })
  await show()
  assert.equal(await summary.count(), 0)
  assert.ok(await page.getByText('Reserved for assignment').isVisible())
  await page.getByRole('button', { name: 'Reserved review', exact: true }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: reserved }])
  assert.deepEqual(errors, [])
})
