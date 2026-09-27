import assert from 'node:assert/strict'
import test from 'node:test'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const p = makeProject('Release', '/fixture', 'main')
  p.workers = ['api', 'web'].map((id, skin) => ({
    id,
    skin,
    name: 'Sky',
    role: 'Developer',
    chat: [],
    queuePaused: true,
  }))
  const task = { id: 'build', title: 'Build styles', worker: 'web', status: 'queued', deps: [], at: 1 }
  p.tasks = [
    task,
    { ...task, id: 'check', title: 'Check contrast', status: 'waiting', deps: [task.id], at: 2 },
    { ...task, id: 'other', worker: 'api', title: 'Other agent only', at: 3 },
  ]
  // The two ID namespaces overlap. Even the current task's namesake receipt must open.
  const message = {
    id: 'check',
    kind: 'message',
    from: 'api',
    to: 'web',
    text: 'Private request',
    at: 4,
    state: 'sent',
  }
  p.messages = [{ ...message, id: 'build', defer: true, at: 5 }, message]
  return p
}

test('Task reviews the whole paused agent queue and resumes only the current reviewed version', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = fixture()
  const show = (project, id = 'check') =>
    page.evaluate(
      (args) => window.show(args),
      [project, { kind: 'task', id }, { online: true, signedIn: true, projects: [project] }],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const resume = page.getByRole('button', { name: 'Resume agent queue', exact: true })
  const summary = page.locator('summary').filter({ hasText: 'Review queue' })
  const review = page.locator('details').filter({ has: summary })
  const body = page.locator('.rd-body')
  const initial = presentProject(p)
  const version = initial.tasks[1].resumeQueueVersion
  assert.match(version, /^[a-f0-9]{64}$/)
  assert.match(initial.messages[1].resumeVersion, /^[a-f0-9]{64}$/)
  assert.notEqual(version, initial.tasks[0].resumeQueueVersion)
  assert.notEqual(version, initial.messages[1].resumeVersion)
  await show(initial)
  assert.ok(await resume.isEnabled())
  assert.match(await body.innerText(), /entire agent queue/i)
  await summary.press('Enter')
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(
    await resume.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.left >= 0 && rect.right <= innerWidth
    }),
  )
  assert.doesNotMatch(await review.textContent(), /Private request|Other agent only/)
  assert.deepEqual(await events(), [])
  for (const [name, kind, id] of [
    [/Open receipt 1/, 'message', 'check'],
    [/Open receipt 2.*Deferred/, 'message', 'build'],
    [/Build styles/, 'task', 'build'],
  ]) {
    await review.getByRole('button', { name }).press('Enter')
    assert.deepEqual(await events(), [{ kind, id }])
  }
  assert.equal(await review.getByRole('button', { name: /Check contrast/ }).count(), 0)

  // The waiting task in between is not a queue position.
  const twins = structuredClone(p)
  twins.tasks.push({ ...twins.tasks[0], id: 'build-next', at: 8 })
  await show(presentProject(twins), 'build-next')
  if (!(await review.evaluate((el) => el.open))) await summary.press('Enter')
  await review.getByText('This task · Queue position 2 of 2').waitFor()
  await review.getByRole('button', { name: /Queue position 1 of 2.*Build styles/ }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: 'build' }])
  assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  const unavailable = async () =>
    assert.equal(await resume.evaluateAll((rows) => rows.some((b) => !b.disabled)), false)
  for (const change of [
    (q) => delete q.tasks[1].resumeQueueVersion,
    (q) => (q.tasks[1].resumeQueueVersion = 'invalid'),
    (q) => delete q.workers[1].resumeQueue,
    (q) => q.workers[1].resumeQueue.messages.pop(),
    (q) => q.workers[1].resumeQueue.tasks.push('other'),
  ]) {
    const q = structuredClone(initial)
    change(q)
    await show(q)
    await unavailable()
    assert.equal(await summary.count(), 0)
    await page.getByRole('button', { name: /^Open .*thread$/ }).press('Enter')
    assert.deepEqual(await events(), [{ kind: 'thread', id: 'web' }])
  }
  for (const change of [
    (q) => (q.demo = true),
    (q) => (q.activityStale = true),
    (q) => (q.storageHold = true),
    (q) => (q.workers[1].threadAccountMismatch = true),
    (q) => (q.workers[1].queuePaused = false),
    (q) => (q.tasks[1].worker = 'api'),
    (q) => (q.tasks[1].status = 'completed'),
  ]) {
    const q = structuredClone(initial)
    change(q)
    await show(q)
    await unavailable()
  }
  const held = presentProject({ ...p, effortPolicy: 'high' })
  await show(held)
  await unavailable()
  assert.match(await body.innerText(), /Next turn on hold/)
  held.tasks[1].resumeQueueVersion = version
  await show(held)
  await unavailable()
  const active = fixture()
  active.workers[1].run = { key: 'busy', turn: 'active', at: 1 }
  const busy = presentProject(active)
  assert.equal(busy.tasks[1].resumeQueueVersion, undefined)
  await show(busy)
  await unavailable()
  // Even a mixed snapshot carrying the old version must not allow an
  // unrelated task to release incoming messages into a live turn.
  busy.tasks[1].resumeQueueVersion = version
  await show(busy)
  await unavailable()
  assert.deepEqual(await events(), [])
  await show(initial)
  // A key held down during a queue update must not approve the new work.
  await resume.focus()
  await page.keyboard.down('Space')
  p.tasks[0].title = 'Build changed styles'
  const changed = presentProject(p)
  const expectedVersion = changed.tasks[1].resumeQueueVersion
  assert.notEqual(expectedVersion, version)
  await show(changed)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  await resume.press('Enter')
  await page.keyboard.press('Enter')
  assert.deepEqual(await events(), [
    { type: 'resumeTaskQueue', data: { worker: 'web', id: 'check', expectedVersion } },
  ])
  assert.equal(await resume.count(), 0)

  p.paused = true
  const paused = presentProject(p)
  await show(paused, 'build')
  assert.match(await body.innerText(), /project queue will stay paused/i)
  await resume.evaluate((el) => {
    el.click()
    el.click()
  })
  assert.deepEqual(await events(), [
    {
      type: 'resumeTaskQueue',
      data: { worker: 'web', id: 'build', expectedVersion: paused.tasks[0].resumeQueueVersion },
    },
  ])
  assert.deepEqual(errors, [])
})
