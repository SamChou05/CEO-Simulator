import assert from 'node:assert/strict'
import test from 'node:test'
import { revisionContinuation } from '../server/revision-input.mjs'
import { peerHold } from '../server/recovery/peer-hold.mjs'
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

function exchange(fields = {}) {
  return {
    id: 'handoff',
    to: scope.worker,
    from: 'second',
    at: 180,
    kind: 'handoff',
    state: 'sent',
    defer: true,
    text: 'Private details',
    files: 'private.ts',
    remaining: 'Private follow-up',
    ...fields,
  }
}

function blockedReview(f) {
  return {
    eligible: false,
    reason: 'Review messages separately.',
    peerHold: peerHold(f.p, f.task, f.task.attempts[0]),
  }
}

test('a narrow Inbox links exact blockers by direction and distinguishes history from pending delivery', async (t) => {
  const f = await setup(t, 'issue')
  if (!f) return
  const { page, p, task, press, button, card, calls, responses, show } = f
  await page.setViewportSize({ width: 320, height: 660 })
  p.workers.push({ id: 'second', name: 'Ada', role: 'Peer', chat: [], skin: 1 })
  p.workers[0].chat.push({ id: scope.attempt, role: 'user', text: task.title, at: 100 })
  p.messages = [
    exchange(),
    exchange({
      id: 'reply',
      from: scope.worker,
      to: 'second',
      kind: 'message',
      defer: false,
      state: 'received',
    }),
    exchange({ id: 'unknown', from: 'gone' }),
  ]
  await show()
  await press('Check turn')
  const region = card.getByRole('region', { name: 'Recovery blockers' })
  const links = region.getByRole('button', { name: /Open receipt/ })
  const inspectHold = async () => {
    responses.reviewRecovery = blockedReview(f)
    await press(inspect)
    await region.waitFor()
    assert.ok(await button(send).isHidden())
    assert.doesNotMatch(await region.innerText(), /private|Private/)
  }
  await inspectHold()
  assert.match(await region.innerText(), /3 blocking messages.*2 verified links/)
  assert.match(
    await links.first().getAttribute('aria-label'),
    /Handoff from Ada \(second\) to Ada \(agent\).*Held for later/,
  )
  assert.match(
    await links.last().getAttribute('aria-label'),
    /Message from Ada \(agent\) to Ada \(second\).*Received/,
  )
  assert.equal(await links.count(), 2)
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await links.last().press('Enter')
  assert.deepEqual(
    calls.splice(0).map((event) => event.type ?? event),
    ['readRecovery', 'reviewRecovery', { kind: 'message', id: 'reply' }],
  )
  p.messages = [
    // Five handoffs within one displayed minute, two at the exact same instant.
    ...Array.from({ length: 5 }, (_, i) =>
      exchange({ id: 'recent-' + i, at: 5000 - Math.floor(i / 2) * 1000 }),
    ),
    exchange({ id: 'past', resume: task.id, state: 'acted' }),
  ]
  await show()
  await inspectHold()
  assert.equal(await links.count(), 5)
  assert.match(await region.innerText(), /6 blocking messages.*5 verified links/)
  assert.match(await region.innerText(), /review the conversation and checkout manually/i)
  assert.match(await links.first().innerText(), /Linked to task/)
  assert.ok(await page.locator('.modal').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Open original conversation').focus()
  // Navigation is recorded in this harness so every link can be tried in sequence.
  const ids = ['past', 'recent-0', 'recent-1', 'recent-2', 'recent-3']
  for (const [i, id] of ids.entries()) {
    await page.keyboard.press('Tab')
    const link = links.nth(i)
    assert.ok(
      await link.evaluate((el) => document.activeElement === el && el.scrollWidth <= el.clientWidth + 1),
    )
    const label = 'Open receipt ' + (i + 1)
    assert.ok((await link.innerText()).includes(label))
    assert.ok((await link.getAttribute('aria-label')).startsWith(label))
    await page.keyboard.press('Enter')
    assert.deepEqual(calls.at(-1), { kind: 'message', id })
  }
  await press('Open original conversation')
  assert.deepEqual(calls.at(-1), { kind: 'thread', id: scope.worker, source: scope.attempt })
  p.messages = []
  p.tasks.push({
    id: 'subtask',
    worker: 'second',
    parent: task.id,
    title: 'Private assignment',
    status: 'completed',
    deps: [],
    at: 105,
  })
  await show()
  await inspectHold()
  assert.equal(await links.count(), 0)
  assert.match(await region.innerText(), /delegated work/)
  assert.ok(await button('Open original conversation').isVisible())
  assert.ok(!calls.some((c) => c.type === 'recoverResult'))
})

test('a changed receipt, its replacement delivery or a stale snapshot retires the previous inspection', async (t) => {
  const f = await setup(t, 'task')
  if (!f) return
  const { p, task, press, show, card, responses, button, calls } = f
  const region = card.getByRole('region', { name: 'Recovery blockers' })
  const row = exchange({ from: undefined, createdByUser: true, attempt: 'delivery-1', resume: task.id })
  p.messages = [row]
  await show()
  await press('Check turn')
  for (const change of [
    () => (row.attempt = 'delivery-2'),
    () => (row.state = 'received'),
    () => (row.to = 'other'),
    () => p.messages.push({ ...row, state: 'acted' }),
    () => (p.activityStale = true),
    () => (p.storageHold = { id: 'held', since: 200 }),
  ]) {
    responses.reviewRecovery = blockedReview(f)
    await press(inspect)
    await region.waitFor()
    assert.equal(await region.getByRole('button', { name: /Open receipt/ }).count(), 1)
    change()
    await show()
    await card.getByText(/recovery details changed/i).waitFor()
    assert.equal(await region.count(), 0)
    delete p.activityStale
    delete p.storageHold
    p.messages = [row]
    row.to = scope.worker
    await show()
    assert.equal(await region.count(), 0)
  }
  const late = Promise.withResolvers()
  const stale = blockedReview(f)
  responses.reviewRecovery = late.promise
  await press(inspect)
  await press('Cancel')
  late.resolve(stale)
  responses.reviewRecovery = { ...stale, peerHold: { ...stale.peerHold, project: 'other' } }
  await press(inspect)
  await card.getByText(/recovery details changed/i).waitFor()
  assert.equal(await region.count(), 0)
  p.messages = []
  await show()
  responses.reviewRecovery = f.preview
  await press(inspect)
  await button(send).waitFor()
  p.messages = [exchange({ from: undefined, createdByUser: true })]
  await show()
  await card.getByText(/recovery details changed/i).waitFor()
  p.messages = []
  await show()
  assert.ok(await button(send).isHidden())
  assert.ok(await button(inspect).isEnabled())
  assert.ok(!calls.some((c) => c.type === 'recoverResult' || c.kind))
})

for (const kind of ['task', 'issue']) {
  test(kind + ' preserves an interruption until the original Codex account is restored', async (t) => {
    const f = await setup(t, kind)
    if (!f) return
    const { p, page, issue, task, button, calls } = f
    const primary = { id: 'default', provider: 'codex', name: 'Personal', online: true, signedIn: true }
    const original = { ...primary, id: 'work', name: 'Work' }
    const worker = p.workers[0]
    worker.accountId = 'work'
    task.attempts[0].accountId = 'work'
    const panel = { kind, id: kind === 'task' ? task.id : issue.id }
    const publish = (...others) =>
      page.evaluate(
        (args) => window.show(args),
        [p, panel, { projects: [p], accounts: [primary, ...others], online: true, signedIn: true }],
      )
    const resume = button('Resume')
    for (const profiles of [
      [],
      [{ ...original, provider: 'claude', name: 'Replacement' }],
      [original, original],
    ]) {
      await publish(...profiles)
      await page.getByText(/Restore the original Codex account/).waitFor()
      assert.ok(await resume.isDisabled())
    }
    worker.threadAccountMismatch = true
    await publish(original)
    assert.ok(await resume.isDisabled())
    delete worker.threadAccountMismatch
    task.attempts[0].accountId = 'other'
    await publish(original)
    assert.ok(await resume.isDisabled())
    task.attempts[0].accountId = worker.accountId
    task.attempts[0].recovery = { thread: 'different-thread' }
    await publish(original)
    assert.ok(await resume.isDisabled())
    task.attempts[0].recovery.thread = worker.codex
    await publish({ ...original, online: false })
    assert.ok(await resume.isEnabled())
    await publish(original)
    assert.equal(await page.getByText(/Restore the original Codex account/).count(), 0)
    assert.ok(await resume.isEnabled())
    assert.deepEqual(calls, [])
  })
}

test('a first Send back needs a current revision proof and no other peer hold', async (t) => {
  const f = await setup(t, 'issue')
  if (!f) return
  const { page, p, task, show, button, press, preview, calls } = f
  const revision = 'a'.repeat(64)
  const [attempt] = task.attempts
  task.continuation = revisionContinuation('Check the timestamp.')
  task.attempts.unshift({ ...attempt, id: 'first', turn: 'first-turn', status: 'completed' })
  attempt.recovery = { thread: 'thread', task: task.id, version: 'v1', revision }
  await show()
  await press('Check turn')
  const changed = page.getByText(/recovery details changed/i)
  for (const proof of [undefined, 'b'.repeat(64)]) {
    preview.revisionProof = proof
    await press(inspect)
    await changed.waitFor()
    assert.ok(await button(send).isHidden())
  }
  preview.revisionProof = revision
  await press(inspect)
  await button(send).waitFor()
  attempt.recovery.revision = 'c'.repeat(64)
  await show()
  await changed.waitFor()
  assert.ok(await button(send).isHidden())
  attempt.recovery.revision = revision
  await show()
  await press(inspect)
  await button(send).waitFor()
  p.messages.push({
    id: 'late',
    kind: 'message',
    to: task.worker,
    at: 202,
    state: 'sent',
    body: 'One more change',
  })
  await show()
  await changed.waitFor()
  assert.ok(await button(send).isHidden())
  assert.ok(calls.every(({ type }) => ['readRecovery', 'reviewRecovery'].includes(type)))
})
