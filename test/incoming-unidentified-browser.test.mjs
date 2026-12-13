import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('Incoming context counts unidentified deliveries without exposing their contents or links', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.setViewportSize({ width: 320, height: 640 })
  const row = (id, text, fields) => ({
    id,
    text,
    from: 'Aya',
    to: 'Rae',
    kind: 'handoff',
    state: 'sent',
    defer: true,
    at: 10,
    ...fields,
  })
  const invalid = row('bad id', 'Private body', {
    kind: 'message',
    files: 'Private file',
    remaining: 'Private plan',
  })
  const crossed = row('crossed', 'Private excerpt')
  const receipt = row('crossed', 'Private receipt', { to: 'Sol', state: 'received' })
  const hidden = [
    invalid,
    crossed,
    receipt,
    row('dup', 'Private A'),
    row('dup', 'Private B', { failed: true }),
  ]
  const reserved = row('assigned', 'Reserved report')
  const ambiguous = row('conflict', 'Conflicting report')
  const project = {
    id: 'web',
    name: 'Web',
    cwd: '/fixture/web',
    branch: 'main',
    workers: ['Aya', 'Rae', 'Sol'].map((name, skin) => ({
      id: name,
      name,
      role: 'Engineer',
      chat: [],
      skin,
    })),
    messages: [reserved, ambiguous],
    tasks: [],
    notes: [],
    events: [],
    issues: [],
    brief: {},
  }
  const assignment = (id, message) => ({
    id,
    title: id,
    worker: 'Rae',
    status: 'queued',
    at: 11,
    deps: [],
    evidence: reviewHandoff(project, message).evidence,
  })
  project.tasks = [
    assignment('Review', reserved),
    assignment('First', ambiguous),
    assignment('Second', ambiguous),
  ]
  const show = (messages, kind = 'incoming') =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...project, messages },
        { kind, worker: 'Rae', tab: 'task' },
      ],
    )
  const body = page.locator('.rd-body')
  const held = page.getByRole('region', { name: 'Held deliveries' })
  const link = page.getByTitle('Inspect incoming context')
  const fits = async () => assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  // A historical receipt for another recipient can invalidate a previously visible row.
  await show([crossed])
  assert.match(await body.innerText(), /Private excerpt/)
  await show([crossed, receipt])
  assert.match(await held.innerText(), /One message is hidden/)
  assert.doesNotMatch(await body.innerText(), /Private |Reserved|Inspect/)
  await show([{ ...invalid, id: undefined }])
  assert.match(await held.innerText(), /One message is hidden/)
  assert.equal(await body.getByRole('button').count(), 0)

  await show(hidden, 'task')
  assert.match(await link.innerText(), /4 messages hidden/)
  await link.press('Enter')
  await show(hidden)
  assert.match(await body.innerText(), /4 of 8 messages/)
  assert.match(await body.innerText(), /invalid or duplicate IDs/i)
  assert.doesNotMatch(await body.innerText(), /Private |Reserved|ambiguous|Inspect/i)
  assert.equal(await body.getByRole('button').count(), 0)
  await fits()

  const mixed = [
    ...hidden,
    reserved,
    ambiguous,
    row('failed', 'Failed report', { failed: true }),
    row('ready', 'Ready report'),
  ]
  await show(mixed, 'task')
  await fits()
  await show(mixed)
  assert.match(await body.innerText(), /8 of 8 messages/)
  assert.doesNotMatch(await body.innerText(), /Private /)
  assert.match(await held.innerText(), /Held deliveries · 7/)
  assert.match(await held.innerText(), /Reserved report/)
  assert.match(await held.innerText(), /task link is ambiguous[\s\S]*Conflicting report/)
  assert.match(await held.innerText(), /Failed report/)
  assert.equal(await held.getByRole('button', { name: 'Inspect delivery' }).count(), 3)
  await held.getByRole('button', { name: 'Open task Review' }).press('Enter')
  const order = page.getByRole('region', { name: 'Delivery order' })
  assert.match(await order.innerText(), /Ready report/)
  await order.getByRole('button', { name: 'Inspect or dismiss' }).press('Enter')
  await fits()
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'incoming', worker: 'Rae', tab: 'task' },
    { kind: 'task', id: 'Review' },
    { kind: 'message', id: 'ready' },
  ])
  assert.deepEqual(errors, [])
})
