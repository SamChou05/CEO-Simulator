import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { presentMessages } from '../server/withdraw-message.mjs'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('a delivery review distinguishes dismissing a retry from revoking an approved handoff', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const p = makeProject('Delivery review', '/fixture', 'main')
  p.workers.push(
    { id: 'dev', name: 'Developer', role: 'Engineer', chat: [] },
    { id: 'qa', name: 'Quinn', role: 'Reviewer', chat: [] },
  )
  const m = {
    id: 'report',
    from: 'dev',
    to: 'qa',
    at: 1,
    kind: 'handoff',
    state: 'sent',
    defer: true,
    text: 'Fixed queueing.',
  }
  p.messages.push(m)
  const { evidence } = reviewHandoff(p, m)
  const task = {
    id: 'inspect',
    title: 'Run the queue tests',
    worker: m.to,
    at: 2,
    status: 'queued',
    deps: [],
    evidence,
  }
  p.tasks.push(task)
  const show = async (panel) =>
    page.evaluate((data) => window.show(data), [{ ...p, messages: presentMessages(p) }, panel])
  assert.equal(presentMessages(p)[0].reservedFor, task.id)
  assert.ok(!('reservedFor' in m))
  await show({ kind: 'message', id: m.id })
  await page.getByText('Reserved for assignment', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Dismiss delivery' }).count(), 0)
  m.failed = true
  m.attempt = 'unconfirmed'
  task.status = 'interrupted'
  const issue = {
    id: 'check',
    kind: 'delivery',
    title: 'Confirm message delivery',
    worker: m.to,
    message: m.id,
    at: 3,
  }
  p.issues.push(issue)
  const panel = { kind: 'issue', id: issue.id }
  await show(panel)
  const warning = page.getByText(/assigned task still has a saved copy/)
  await warning.waitFor()
  await page.getByRole('button', { name: /Run the queue tests/ }).click()
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'task', id: task.id }])
  task.status = 'cancelled'
  await show(panel)
  assert.equal(await warning.count(), 0)
  assert.equal(presentMessages(p)[0].reservedFor, undefined)
  await page.getByText('Dismiss closes this request without retrying delivery.').waitFor()
  // A dispatched task retains its attempt after a lost confirmation.
  task.attempts = [{ id: m.attempt, worker: m.to, deferred: [m.id], startedAt: 5 }]
  await show(panel)
  await page.getByText(/Resume holds this handoff for a new assignment/).waitFor()
  m.failed = false
  m.attempt = null
  issue.closed = 'Resume'
  assert.equal(presentMessages(p)[0].deliveryHold, 'cancelled')
  await show({ kind: 'message', id: m.id })
  await page.getByText('Needs a new assignment', { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Dismiss delivery' }).waitFor()
  await page.getByRole('button', { name: 'Prepare assignment' }).waitFor()
  const duplicate = { ...task, id: 'duplicate' }
  p.tasks.push(duplicate)
  assert.equal(presentMessages(p)[0].deliveryHold, 'ambiguous')
  await show({ kind: 'message', id: m.id })
  await page.getByText(/conflicting task links/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Dismiss delivery' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: 'Prepare assignment' }).count(), 0)
  assert.deepEqual(errors, [])
})
