import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const scope = { worker: 'agent', task: 'job', attempt: 'run' }
const target = { ...scope, turn: 'original', expectedAssignmentVersion: 'v1' }
const original = 'Exact final answer\n\n' + 'x'.repeat(2450) + '\n<img src="/never-load"> **plain text**'
const inspect = 'Review original result'
const send = 'Send to result review'

async function setup(t, pageKind) {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const worker = { id: scope.worker, name: 'Ada', role: 'Developer', codex: 'thread', skin: 2, chat: [] }
  const attempt = {
    id: scope.attempt,
    worker: worker.id,
    turn: target.turn,
    cwd: '/fixture',
    status: 'interrupted',
    startedAt: 100,
    endedAt: 200,
    shared: false,
  }
  const task = {
    id: scope.task,
    title: 'Rebuild search index',
    worker: worker.id,
    assignmentVersion: 'v1',
    at: 50,
    deps: [],
    status: 'interrupted',
    attempts: [attempt],
  }
  const issue = {
    id: 'notice',
    task: task.id,
    worker: worker.id,
    at: 200,
    kind: 'interrupted',
    title: 'Turn interrupted',
    reason: 'Relay restarted.',
  }
  const p = {
    id: 'garden',
    name: 'Garden',
    branch: 'main',
    cwd: '/fixture',
    events: [],
    notes: [],
    workers: [worker],
    tasks: [task],
    issues: [issue],
    messages: [],
  }
  const panel = { kind: pageKind, id: pageKind === 'issue' ? issue.id : task.id }
  const show = (at = panel) => page.evaluate((data) => window.show(data), [p, at])
  const report = {
    attempt: scope.attempt,
    turn: target.turn,
    state: 'completed',
    threadActive: false,
    checkedAt: Date.now(),
    summary: 'Codex history',
    reply: 'Earlier preview',
    truncated: true,
    files: [],
  }
  const at = Date.now()
  const preview = {
    ...scope,
    turn: target.turn,
    thread: worker.codex,
    eligible: true,
    item: 'item',
    reply: original,
    review: 'receipt',
    checkedAt: at,
    expiresAt: at + 300000,
    checkout: { branch: 'main', revision: 'acbd'.repeat(10), dirty: false },
  }
  const calls = []
  const responses = { readRecovery: report, reviewRecovery: preview, recoverResult: 'review' }
  await page.exposeFunction('collect', (event) => {
    calls.push(event)
    const response = responses[event.type]
    if (response instanceof Error) throw response
    return response
  })
  await page.evaluate((kind) => {
    document.querySelector('.shade').className = 'shade panel-' + kind
    window.events = { push: window.collect }
  }, pageKind)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const press = (name) => button(name).press('Enter')
  const card = page.getByRole('region', { name: 'Turn recovery' })
  const answer = page.getByRole('region', { name: 'Original Codex result' })
  await show()
  t.after(() => assert.deepEqual(errors, []))
  return { page, p, task, issue, button, press, show, card, answer, calls, report, preview, responses }
}

test('interruption in a narrow Inbox inspects first, then sends only the reviewed binding for a separate decision', async (t) => {
  const f = await setup(t, 'issue')
  if (!f) return
  const { page, card, answer, button, press, calls, preview, responses } = f
  await page.setViewportSize({ width: 320, height: 700 })
  assert.deepEqual(calls, [])
  assert.ok(await button(inspect).isHidden())
  await press('Check turn')
  await card.getByText('Earlier preview').waitFor()
  assert.ok(await button(send).isHidden())
  await press(inspect)
  await answer.waitFor()
  assert.deepEqual(calls.splice(0), [
    { type: 'readRecovery', data: scope },
    { type: 'reviewRecovery', data: target },
  ])
  assert.equal(await answer.textContent(), original)
  assert.equal(await answer.locator('img, a').count(), 0)
  assert.ok(await answer.evaluate((el) => el === document.activeElement))
  assert.doesNotMatch(await card.innerText(), /Earlier preview/)
  assert.match(await card.innerText(), /Ada · Rebuild search index/)
  await card.getByText(/Clean checkout/).click()
  await card.getByText(preview.checkout.revision).waitFor()
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(await button('Resume').isEnabled())
  assert.ok(await button('Accept result').isHidden())
  const pending = Promise.withResolvers()
  responses.recoverResult = pending.promise
  try {
    await button(send).evaluate((el) => {
      el.click()
      el.click()
    })
    await button('Sending…').waitFor()
    assert.ok(await button('Resume').isDisabled())
    assert.ok(await button('Check again').isDisabled())
  } finally {
    pending.resolve('review')
  }
  await page.getByText(/Sent to result review/).waitFor()
  const [post, link] = calls
  assert.equal(typeof post.data.key, 'string')
  assert.deepEqual(calls, [
    { type: 'recoverResult', data: { ...target, key: post.data.key, review: preview.review } },
    { kind: 'issue', id: 'review' },
  ])
  assert.ok(await button(send).isHidden())
})

test('open previews expire and a live review arriving before the response stays linked by exact issue and task', async (t) => {
  const f = await setup(t, 'issue')
  if (!f) return
  const { page, p, task, issue, show, card, button, press, calls, preview, responses } = f
  await page.clock.install({ time: new Date(preview.checkedAt) })
  await press('Check turn')
  await press(inspect)
  await button(send).waitFor()
  await page.clock.fastForward(301000)
  await card.getByText(/inspection expired/).waitFor()
  assert.ok(await button(send).isHidden())
  assert.ok(!calls.some((c) => c.type === 'recoverResult'))

  preview.checkedAt += 301000
  preview.expiresAt += 301000
  const pending = Promise.withResolvers()
  responses.recoverResult = pending.promise
  const link = { kind: 'issue', id: 'review' }
  try {
    await press(inspect)
    await press(send)
    await button('Sending…').waitFor()
    Object.assign(issue, { closed: 'Sent for review', recoveredReview: link.id })
    p.issues.push({ ...issue, id: link.id, kind: 'review', closed: undefined, result: original })
    task.status = 'blocked'
    await show()
    await button('Open result review').waitFor()
  } finally {
    pending.resolve(link.id)
  }
  await press('Open result review')
  assert.deepEqual(
    calls.filter((event) => event.kind),
    [link],
  )
  p.issues[1].task = 'another'
  await show()
  assert.ok(await button('Open result review').isHidden())
})

test('late or mismatched previews, expired reviews and stale submissions leave ordinary recovery available', async (t) => {
  const f = await setup(t, 'task')
  if (!f) return
  const { page, task, show, card, answer, button, press, calls, preview, responses } = f
  await page.setViewportSize({ width: 1200, height: 800 })
  await press('Check turn')
  for (const replace of ['cancel', 'new version', 'close']) {
    const late = Promise.withResolvers()
    responses.reviewRecovery = late.promise
    try {
      await press(inspect)
      await card.getByText(/Inspecting the original/).waitFor()
      if (replace === 'cancel') await press('Cancel')
      if (replace === 'new version') {
        task.assignmentVersion = 'v2'
        await show()
        task.assignmentVersion = 'v1'
        await show()
      }
      if (replace === 'close') {
        await show({ kind: 'issue', id: 'notice' })
        await show()
      }
    } finally {
      late.resolve(preview)
    }
    if (replace !== 'cancel') await press('Check turn')
    await button(inspect).waitFor()
    assert.ok(await button(send).isHidden())
  }
  for (const [value, reason] of [
    [{ eligible: false, reason: 'The checkout changed.' }, /checkout changed/],
    [{ ...preview, turn: 'later' }, /could not be matched/],
    [new Error('Codex offline'), /Codex offline/],
    [{ ...preview, checkedAt: 100, expiresAt: 200 }, /inspection expired/],
  ]) {
    responses.reviewRecovery = value
    await press(inspect)
    await card.getByText(reason).waitFor()
    assert.ok(await button(send).isHidden())
    assert.ok(await button('Resume').isEnabled())
  }
  responses.reviewRecovery = preview
  await press(inspect)
  await answer.waitFor()
  await press('Back to history')
  assert.ok(await button(send).isHidden())
  assert.ok(!calls.some((c) => c.type === 'recoverResult'))
  for (const response of [new Error('Stale inspection'), 'review']) {
    responses.recoverResult = response
    await press(inspect)
    await press(send)
    if (response instanceof Error) {
      await card.getByText(/Sending was not confirmed/).waitFor()
      assert.ok(await button(send).isHidden())
      assert.ok(await button('Resume').isEnabled())
    } else await card.getByText(/Sent to result review/).waitFor()
  }
  const posts = calls.filter((c) => c.type === 'recoverResult')
  assert.equal(posts.length, 2)
  assert.deepEqual(posts[0], posts[1])
})

test('active, failed and stop-held turns remain informational and ordinary Resume still works', async (t) => {
  const f = await setup(t, 'issue')
  if (!f) return
  const { issue, show, card, button, press, calls, report } = f
  report.threadActive = true
  await press('Check turn')
  await card.getByText(/This thread is active/).waitFor()
  assert.ok(await button(inspect).isHidden())
  Object.assign(report, { state: 'failed', threadActive: false })
  await press('Check again')
  await card.getByText('Turn failed').waitFor()
  assert.ok(await button(inspect).isHidden())
  issue.stop = { kind: 'interrupt', questions: [] }
  report.state = 'completed'
  await show()
  await press('Check turn')
  await card.getByText('Turn completed').waitFor()
  assert.ok(await button(inspect).isHidden())
  delete issue.stop
  await show()
  await press('Check turn')
  await press('Resume')
  const { type, data } = calls.at(-1)
  assert.equal(type, 'resolve')
  assert.equal(data.id, issue.id)
  assert.equal(data.answer, 'Resume')
  assert.equal(data.expectedAttemptId, scope.attempt)
  assert.equal(data.expectedAssignmentVersion, target.expectedAssignmentVersion)
  assert.ok(calls.every((c) => ['readRecovery', 'resolve'].includes(c.type)))
})
