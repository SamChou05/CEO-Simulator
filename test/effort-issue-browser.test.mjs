import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('the waiting sender and the receipt link to the same recipient hold', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const project = makeProject('Review', '/fixture', 'main')
  project.effortPolicy = 'medium'
  project.workers.push(
    { id: 'writer', name: 'Rio', skin: 0, role: 'Writer', chat: [], model: 'good' },
    { id: 'reviewer', name: 'Pip', skin: 1, role: 'QA', chat: [], model: 'limited' },
  )
  project.tasks.push({
    id: 'draft',
    title: 'Draft docs',
    worker: 'writer',
    status: 'waiting',
    at: 1,
    deps: [],
    peer: true,
  })
  project.messages.push({
    id: 'ask',
    task: 'draft',
    from: 'writer',
    to: 'reviewer',
    state: 'sent',
    kind: 'question',
    at: 2,
    text: 'Which format?',
  })
  const models = [
    { id: 'good', efforts: ['medium'] },
    { id: 'limited', efforts: ['low'] },
  ]
  const p = presentProject(project, { models }, () => true, { limit: 0, occupied: 0 })
  const [issue] = p.issues
  assert.equal(issue.worker, 'reviewer')
  const show = (panel) => page.evaluate((args) => window.show(args), [p, panel, { projects: [p], models }])
  await show({ kind: 'task', id: 'draft' })
  await page.getByRole('button', { name: /View reasoning hold/ }).click()
  await show({ kind: 'message', id: 'ask' })
  assert.ok(await page.getByText('Delivery is waiting for compatible reasoning settings.').isVisible())
  await page.getByRole('button', { name: /View reasoning hold/ }).click()
  assert.deepEqual(await page.evaluate(() => window.events), Array(2).fill({ kind: 'issue', id: issue.id }))
  assert.deepEqual(errors, [])
})

test('an Inbox effort hold only opens settings and work for the affected agent', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const project = makeProject('Docs', '/fixture', 'main')
  project.effortPolicy = 'high'
  const worker = { id: 'studio-sky', name: 'Sky', accountId: 'work', skin: 2, role: 'Writer', chat: [] }
  project.workers.push({ ...worker, id: 'personal-sky', accountId: 'default' }, worker)
  worker.model = 'model-' + 'x'.repeat(80)
  project.tasks.push({
    id: 'docs',
    title: 'Update docs',
    worker: worker.id,
    status: 'queued',
    at: 1,
    deps: [],
  })
  project.messages.push({
    id: 'msg',
    to: worker.id,
    state: 'sent',
    kind: 'message',
    at: 2,
    text: 'Check links',
    resume: 'docs',
  })
  const accounts = [{ id: 'work', name: 'Studio', models: [{ id: worker.model, efforts: ['low'] }] }]
  const p = presentProject(project, { accounts }, () => true, { limit: 0, occupied: 0 })
  const issue = p.issues.find((item) => item.kind === 'effort')
  const [task] = p.tasks
  const [message] = p.messages
  const show = () =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'issue', id: issue.id }, { projects: [p], accounts }],
    )
  const button = (name) => page.getByRole('button', { name })
  const events = () => page.evaluate(() => window.events.splice(0))
  await page.setViewportSize({ width: 320, height: 640 })
  await show()
  const body = page.locator('.rd-body')
  for (const text of [
    issue.title,
    issue.reason,
    worker.id,
    'Studio',
    'Role effort policy',
    'may start automatically',
  ])
    assert.ok((await body.innerText()).includes(text), text)
  assert.ok(
    await body.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  assert.equal(await body.locator('form, input, textarea, button:not([type=button])').count(), 0)
  assert.equal(await body.getByRole('button').count(), 6)
  for (const name of [
    'Sky',
    'Edit agent',
    'Project settings',
    'Connection',
    'Update docs',
    'View message receipt',
  ])
    await button(name).press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'thread', id: worker.id, source: undefined },
    { kind: 'worker', id: worker.id },
    { kind: 'settings', tab: 'project' },
    { kind: 'settings', tab: 'account' },
    { kind: 'task', id: task.id },
    { kind: 'message', id: message.id },
  ])

  p.activityStale = true
  await show()
  assert.ok(await page.getByText('Last known effort hold').isVisible())
  assert.match(await body.innerText(), /reconnecting/)
  assert.equal(await button(/Edit agent|Project settings/).count(), 0)

  p.activityStale = false
  delete issue.task
  issue.reason = 'Reconnect this account to confirm its reasoning levels.'
  await show()
  assert.ok(await page.getByText(issue.reason).isVisible())
  assert.ok(await button('View message receipt').isVisible())
  assert.equal(await button('Update docs').count(), 0)

  // A reassigned task or ambiguous receipt must not link to someone else's work.
  issue.task = task.id
  task.worker = p.workers[0].id
  p.messages.push({ ...message })
  await show()
  assert.equal(await button(/Update docs|View message receipt/).count(), 0)
  p.issues.length = 0
  await show()
  assert.ok(await page.getByText('Reasoning hold no longer listed').isVisible())
  assert.equal(await body.getByRole('button').count(), 0)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
