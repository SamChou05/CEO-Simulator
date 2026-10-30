import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('the receipt editor and linked answer keep the verified mission and task identity', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 620 })
  const p = makeProject('Atlas', '/fixture', 'main')
  p.workers = ['Kai', 'Luna', 'Rio'].map((id, skin) => ({ id, name: id, role: 'Writer', skin, chat: [] }))
  p.tasks = ['east0001', 'west0002'].map((tag, index) => ({
    id: 'assignment-' + tag,
    title: 'Check routing',
    worker: p.workers[index].id,
    at: index + 1,
    status: 'waiting',
    deps: [],
  }))
  const [request, sender] = p.tasks
  p.missions = p.tasks
    .map(({ id, at }) => ({ id: 'run-' + at, at, goal: 'Publish docs', steps: [{ id: 'review', task: id }] }))
    .reverse()
  const q = {
    id: 'q',
    from: 'Kai',
    to: 'Luna',
    text: 'Which endpoint?',
    kind: 'question',
    task: request.id,
    state: 'received',
    at: 3,
    receivedAt: 4,
    attempt: 'finished',
  }
  p.messages = [q]
  p.issues = [
    {
      id: 'i',
      kind: 'question',
      peerQuestion: true,
      message: q.id,
      worker: q.from,
      task: q.task,
      title: q.text,
      at: 5,
      answerVersion: 'a'.repeat(64),
    },
  ]
  const show = (id) => page.evaluate((data) => window.show(data), [p, { kind: 'message', id }])
  const body = page.locator('.rd-body')
  const east = /Run 1 · Publish docs · Task #east0001/
  const west = /Run 2 · Publish docs · Task #west0002/
  await show(q.id)
  assert.match(await body.innerText(), east)
  await page.getByRole('button', { name: 'Answer question' }).press('Enter')
  await page.getByRole('textbox').fill('Draft')
  assert.match(await body.innerText(), east)
  assert.doesNotMatch(await body.innerText(), west)
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  // A later owner is safe to link only with an authentic historical sender.
  p.issues = []
  Object.assign(q, { state: 'acted', actedAt: 6, result: 'Use v2', senderAttempt: 'asking' })
  p.messages.unshift({
    id: 'answer',
    kind: 'message',
    replyTo: q.id,
    resume: q.task,
    task: sender.id,
    from: q.to,
    to: q.from,
    state: 'sent',
    text: q.result,
    at: 6,
  })
  request.worker = 'Rio'
  request.attempts = [
    { id: 'asking', worker: 'Kai', startedAt: 2, endedAt: 4, turn: 'first', status: 'completed' },
  ]
  await show(q.id)
  assert.match(await body.innerText(), east)
  assert.doesNotMatch(await body.innerText(), west)
  await show('answer')
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  const section = (name) => page.getByText(name, { exact: true }).locator('..')
  const asking = section('Requesting task')
  const sending = section('Sender’s task')
  assert.match(await asking.innerText(), east)
  assert.match(await sending.innerText(), west)
  for (const row of [asking, sending]) await row.getByRole('button').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'task', id: request.id },
    { kind: 'task', id: sender.id },
  ])
  request.attempts.push({ ...request.attempts[0] })
  await show('answer')
  assert.equal(await asking.count(), 0)
  assert.doesNotMatch(await body.innerText(), /east0001|Run 1/)
  assert.match(await sending.innerText(), west)
  await show(q.id)
  assert.equal(await asking.count(), 0)
  assert.doesNotMatch(await body.innerText(), /east0001|Run 1/)
  assert.deepEqual(errors, [])
})
