import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const primary = { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: true }
const original = { ...primary, id: 'work', name: 'Work' }

test('Inbox retains a delivery decision until the exact profile returns, without blocking Dismiss', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 600 })
  const p = makeProject('Mailbox', '/fixture', 'main')
  const worker = {
    id: 'b',
    name: 'Ben',
    role: 'API',
    skin: 1,
    chat: [],
    accountId: 'work',
    codex: 'acct:work:c2FtZQ',
  }
  p.workers.push({ id: 'a', name: 'Ada', role: 'Docs', skin: 0, chat: [] }, worker)
  const attempt = {
    id: 'run',
    worker: worker.id,
    accountId: 'work',
    startedAt: 2,
    cwd: p.cwd,
    status: 'failed',
  }
  const m = {
    id: 'handoff',
    at: 1,
    from: 'a',
    to: worker.id,
    kind: 'handoff',
    text: 'Review summary',
    state: 'sent',
    failed: true,
    attempt: 'run',
    attempts: [attempt],
  }
  const issue = {
    id: 'failure',
    kind: 'failed',
    at: 3,
    title: 'Delivery failed',
    worker: worker.id,
    message: m.id,
  }
  p.messages.push(m)
  p.issues.push(issue)
  const panel = { kind: 'issue', id: issue.id }
  const publish = (...profiles) =>
    page.evaluate(
      (args) => window.show(args),
      [p, panel, { online: true, signedIn: true, projects: [p], accounts: [primary, ...profiles] }],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const resume = button('Resume')
  const dismiss = button('Dismiss')
  const calls = () => page.evaluate(() => JSON.parse(JSON.stringify(window.events.splice(0))))
  for (const profiles of [
    [],
    [{ ...original, provider: 'claude' }],
    [original, original],
    [{ ...original, accountChanged: true }],
  ]) {
    await publish(...profiles)
    assert.ok(await resume.isDisabled())
    assert.ok(await dismiss.isEnabled())
    assert.match(await page.locator('.rd-issue').innerText(), /Restore the original Codex account/)
  }
  assert.deepEqual(await calls(), [])
  await dismiss.press('Enter')
  assert.deepEqual(await calls(), [{ type: 'resolve', data: { id: issue.id, answer: 'Dismiss' } }])
  worker.threadAccountMismatch = true
  await publish(original)
  assert.ok(await resume.isDisabled())
  delete worker.threadAccountMismatch
  for (const override of [{ worker: 'a' }, { accountId: 'default' }, { provider: 'claude' }]) {
    m.attempts = [{ ...attempt, ...override }]
    await publish(original)
    assert.ok(await resume.isDisabled())
  }
  m.attempts = [attempt]
  issue.kind = 'interrupted'
  await publish({ ...original, online: false, signedIn: false })
  assert.ok(await resume.isEnabled())
  // A failed steer can reference a turn without owning an attempt history.
  issue.kind = 'delivery'
  m.attempt = 'steered'
  delete m.attempts
  await publish()
  assert.ok(await resume.isDisabled())
  await publish(original)
  assert.ok(await resume.isEnabled())
  await resume.press('Enter')
  assert.deepEqual(await calls(), [{ type: 'resolve', data: { id: issue.id, answer: 'Resume' } }])
  assert.deepEqual(errors, [])
})

test('account changes invalidate an unconfirmed action review on Task and Inbox Resume', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = makeProject('Task', '/fixture', 'main')
  p.workers.push({ id: 'a', name: 'Ada', role: 'Docs', skin: 0, chat: [] })
  const task = {
    id: 'job',
    worker: 'a',
    at: 1,
    title: 'Review',
    status: 'interrupted',
    deps: [],
    assignmentVersion: 'v1',
    attempts: [
      {
        id: 'run',
        worker: 'a',
        turn: 'turn',
        cwd: p.cwd,
        startedAt: 1,
        status: 'interrupted',
        unconfirmed: [{ kind: 'command', at: 2, event: 'event' }],
      },
    ],
  }
  p.tasks.push(task)
  p.issues.push({
    id: 'issue',
    at: 3,
    worker: 'a',
    task: task.id,
    kind: task.status,
    title: 'Task interrupted',
  })
  const resume = page.getByRole('button', { name: 'Resume', exact: true })
  const check = page.getByRole('region', { name: 'Unconfirmed actions' }).getByRole('checkbox')
  for (const panel of [
    { kind: 'task', id: task.id },
    { kind: 'issue', id: 'issue' },
  ]) {
    const show = (accountChanged) =>
      page.evaluate(
        (args) => window.show(args),
        [
          p,
          panel,
          { online: true, signedIn: true, projects: [p], accounts: [{ ...primary, accountChanged }] },
        ],
      )
    await show(false)
    await check.press('Space')
    assert.ok(await resume.isEnabled())
    await show(true)
    assert.ok(await resume.isDisabled())
    assert.ok(await check.isDisabled())
    await show(false)
    assert.ok(!(await check.isChecked()))
    assert.ok(await resume.isDisabled())
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
