import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const project = {
  id: 'local',
  name: 'Project',
  cwd: '/fixture',
  branch: 'main',
  workers: ['Ari', 'Bea', 'Kai'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Developer',
    chat: [],
    archived: skin === 0,
  })),
  notes: [],
  messages: [],
  issues: [],
  events: [],
  tasks: [
    {
      id: 'release',
      worker: 'Kai',
      title: 'Check API',
      status: 'completed',
      at: 1,
      deps: [],
      attempts: ['Ari', 'Ari'].map((worker, i) => ({
        id: 'run' + (i + 1),
        worker,
        startedAt: i + 1,
        status: 'completed',
        cwd: '/fixture',
      })),
    },
    { id: 'other', worker: 'Bea', title: 'Elsewhere', status: 'completed', at: 2, deps: [] },
  ],
}
const question = {
  id: 'q',
  kind: 'question',
  from: 'Ari',
  to: 'Bea',
  task: 'release',
  senderAttempt: 'run1',
  at: 1,
  text: 'Which endpoint?',
  state: 'acted',
  result: 'Use v2',
}
const reply = {
  id: 'r',
  replyTo: 'q',
  kind: 'handoff',
  from: 'Bea',
  to: 'Ari',
  task: 'other',
  resume: 'release',
  attempt: 'run2',
  at: 2,
  text: 'Use v2',
  remaining: 'Verify client bindings',
  state: 'received',
}
const unrelated = {
  id: 'elsewhere',
  from: 'Bea',
  to: 'Kai',
  task: 'other',
  kind: 'message',
  text: 'Unrelated',
  at: 3,
  state: 'sent',
}

test('task correspondence stays compact, tracks a reply and opens exact messages by keyboard', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 720 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const show = (messages, p = project) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, messages },
        { kind: 'task', id: 'release' },
      ],
    )
  const section = page.locator('.rd-correspondence')
  const summary = section.locator('summary')
  const rows = section.getByRole('button')
  const events = () => page.evaluate(() => window.events.splice(0))
  const compact = async () =>
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  await show([unrelated])
  assert.equal(await section.count(), 0)
  await show([reply, unrelated, question])
  assert.equal(await section.count(), 1)
  assert.match(await summary.innerText(), /Correspondence \(2\)/)
  assert.match(await summary.innerText(), /1 open/)
  assert.equal(await rows.count(), 0)
  await summary.focus()
  await page.keyboard.press('Enter')
  await rows.first().waitFor()
  assert.equal(await rows.count(), 2)
  assert.equal(await section.locator('.rd-exchange').count(), 1)
  assert.doesNotMatch(await section.innerText(), /Unrelated|Kai/)
  assert.match(await rows.first().innerText(), /Ari \(archived\).*Bea/s)
  assert.match(await rows.first().innerText(), /Asked on run 1/)
  assert.match(await rows.last().innerText(), /Handoff reply.*Remaining.*Verify client bindings.*To run 2/s)
  await compact()
  for (const [id, key] of [
    ['q', 'Enter'],
    ['r', 'Space'],
  ]) {
    await page.keyboard.press('Tab')
    await page.keyboard.press(key)
    assert.deepEqual(await events(), [{ kind: 'message', id }])
  }

  const long = 'deliberately-long-label-'.repeat(14)
  await show([{ ...reply, remaining: long }, question], {
    ...project,
    workers: project.workers.map((w) => ({ ...w, name: w.name + long })),
  })
  await compact()
  assert.ok(await rows.first().evaluate((el) => el.getBoundingClientRect().height < 150))
  await show([{ ...reply, state: 'acted' }, question])
  assert.doesNotMatch(await summary.innerText(), /open/)
  assert.match(await rows.last().innerText(), /Acted on/)
  await page.setViewportSize({ width: 1000, height: 860 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'))
  await show([{ ...reply, failed: true, state: 'sent' }, question])
  assert.match(await rows.last().innerText(), /Failed/)
  await compact()
  const pending = { ...question, state: 'sent', result: undefined }
  await show([pending], {
    ...project,
    workers: project.workers.map((w) =>
      w.id === 'Ari' ? { ...w, archived: false, run: { task: 'release', stop: 'cancel' } } : w,
    ),
  })
  assert.match(await rows.first().innerText(), /On hold/)
  const exchange = { kind: 'exchange', id: 'review', worker: 'Bea', deliveries: ['q'] }
  await show([pending], { ...project, issues: [exchange] })
  assert.match(await rows.first().innerText(), /On hold/)
  await show([pending], { ...project, issues: [{ ...exchange, deliveries: ['another'] }] })
  assert.match(await rows.first().innerText(), /Sent/)
  await summary.press('Space')
  await rows.first().waitFor({ state: 'hidden' })
  await show([{ ...question, id: 'q2', task: 'other' }], { ...project, id: 'different' })
  assert.equal(await section.count(), 0)
  assert.deepEqual(errors, [])
})
