import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const scope = { worker: 'w', task: 'job', attempt: 'attempt' }
const version = 'a'.repeat(32)
const binding = { thread: 'acct:studio:YWJj', task: scope.task, version }
const report = {
  state: 'unknown',
  attempt: scope.attempt,
  files: [],
  checkedAt: Date.now(),
  truncated: false,
  summary: 'No unique match in the available history. The attempt may have run.',
}

async function setup(t, kind) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 640 })
  const status = kind === 'issue' ? 'interrupted' : 'failed'
  const account = { id: 'studio', name: 'Studio', provider: 'codex', online: true, signedIn: true }
  const worker = {
    id: scope.worker,
    name: 'Ada',
    role: 'Engineer',
    skin: 1,
    chat: [],
    accountId: account.id,
    codex: binding.thread,
    missionVersion: 'v1',
  }
  const attempt = {
    id: scope.attempt,
    worker: worker.id,
    accountId: account.id,
    cwd: '/fixture',
    status,
    shared: false,
    startedAt: 100,
    endedAt: 200,
    recovery: binding,
  }
  const task = {
    id: scope.task,
    worker: worker.id,
    assignmentVersion: version,
    title: 'Ship docs',
    at: 1,
    deps: [],
    status,
    attempts: [attempt],
  }
  const issue = { id: 'request', task: task.id, worker: worker.id, at: 201, kind: status, title: 'Turn lost' }
  const project = {
    id: 'garden',
    name: 'Garden',
    cwd: attempt.cwd,
    branch: 'main',
    workers: [worker],
    tasks: [task],
    notes: [],
    events: [],
    issues: [issue],
    messages: [],
  }
  const panel = { kind, id: kind === 'task' ? task.id : issue.id }
  const show = (changes = {}, profile = {}) => {
    const p = { ...project, ...changes }
    const accounts = [
      { ...account, id: 'default' },
      { ...account, ...profile },
    ]
    return page.evaluate(
      (data) => window.show(data),
      [p, panel, { projects: [p], online: true, signedIn: true, accounts }],
    )
  }
  await page.evaluate((kind) => {
    document.querySelector('.shade').className = 'shade panel-' + kind
    window.calls = []
    window.events = {
      push: (action) => {
        window.calls.push(action)
        window.read = Promise.withResolvers()
        return window.read.promise
      },
    }
  }, kind)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settle = (value) =>
    page.evaluate(async (value) => {
      window.read.resolve(value)
      await window.read.promise
    }, value)
  const calls = () => page.evaluate(() => window.calls)
  await show()
  return { page, button, show, settle, calls, task, issue, attempt, worker }
}

test('Inbox checks a lost submission by keyboard without resuming or accepting a result', async (t) => {
  const ui = await setup(t, 'issue')
  if (!ui) return
  const { page, button, settle, calls } = ui
  const card = page.locator('.rd-recovery')
  const conversation = button('Open original conversation')
  assert.equal(await conversation.count(), 0)
  assert.equal(await button('Check submission').count(), 1)
  assert.match(await card.innerText(), /Resume could repeat work/)
  assert.deepEqual(await calls(), [])
  await button('Check submission').press('Enter')
  assert.ok(await button('Checking…').isDisabled())
  await settle(report)
  await card.getByText(report.summary).waitFor()
  assert.match(await card.innerText(), /Submission unconfirmed/)
  assert.ok(await conversation.isVisible())
  for (const state of ['completed', 'failed', 'interrupted']) {
    await button('Check again').press('Space')
    await settle({ ...report, startMatch: state, summary: 'Relay has not changed the task.' })
    await card.getByText('Matching Codex turn · ' + state).waitFor()
    assert.equal(await card.getAttribute('data-state'), 'unknown')
    assert.ok(await conversation.isVisible())
    assert.equal(
      await page
        .getByRole('button', { name: /Review original result|Send to result review|Accept result/ })
        .count(),
      0,
    )
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await button('Resume').isEnabled())
  }
  await button('Check again').press('Enter')
  await settle({ ...report, state: 'completed', reply: 'Unexpected result', files: ['hidden'] })
  await card.getByRole('alert').waitFor()
  assert.doesNotMatch(await card.innerText(), /Matching Codex turn|Unexpected result|hidden/)
  await button('Check again').press('Enter')
  await settle({ ...report, truncated: true, startMatch: 'completed', summary: 'Contradictory match' })
  await card.getByRole('alert').waitFor()
  assert.doesNotMatch(await card.innerText(), /Matching Codex turn|Contradictory match/)
  assert.equal(await conversation.count(), 0)
  assert.deepEqual(await calls(), Array(6).fill({ type: 'readRecovery', data: scope }))
})

test('Task rejects unbound submissions and retires reports on account or assignment changes', async (t) => {
  const ui = await setup(t, 'task')
  if (!ui) return
  const { page, button, show, settle, calls, task, issue, attempt, worker } = ui
  const check = button('Check submission')
  const replace = (patch) => ({ tasks: [{ ...task, attempts: [{ ...attempt, ...patch }] }] })
  for (const patch of [
    replace({ recovery: undefined }),
    replace({ recovery: { ...binding, task: 'other' } }),
    replace({ recovery: { ...binding, thread: 'other' } }),
    replace({ recovery: { ...binding, version: undefined } }),
    replace({ accountId: 'default' }),
    { issues: [] },
    { issues: [{ ...issue, closed: 'Dismissed' }] },
    { tasks: [{ ...task, continuation: 'Discuss changes' }] },
    { workers: [{ ...worker, imported: true }] },
    replace({ moveNote: { worker: worker.id, attempt: 'source' } }),
    replace({ planning: true }),
    replace({ deferred: ['unconfirmed'] }),
    replace({ provider: 'claude' }),
    { issues: [{ ...issue, message: 'message' }] },
    { issues: [{ ...issue, stop: { kind: 'interrupt', questions: [] } }] },
    { issues: [issue, { ...issue, id: 'alias' }] },
    { workers: [worker, { ...worker, id: 'alias' }] },
    { workers: [worker, { ...worker, id: 'alias', codex: 'other', run: { task: task.id } }] },
    {
      messages: [
        {
          id: 'delivery',
          kind: 'message',
          state: 'sent',
          to: worker.id,
          attempt: attempt.id,
          text: 'Held',
          at: 1,
        },
      ],
    },
    { tasks: [task, { ...task, id: 'duplicate' }] },
    { tasks: [{ ...task, assignmentVersion: 'b'.repeat(32) }] },
    { workers: [{ ...worker, run: { task: 'active' } }] },
    { activityStale: true },
    { storageHold: { id: 'lost', since: 1 } },
  ]) {
    await show(patch)
    assert.equal(await check.count(), 0, JSON.stringify(patch))
  }
  for (const profile of [
    { accountChanged: true },
    { online: false },
    { signedIn: false },
    { provider: 'claude' },
  ]) {
    await show({}, profile)
    assert.equal(await check.count(), 0, JSON.stringify(profile))
  }
  await show()
  const result = { ...report, startMatch: 'completed', summary: 'First observation' }
  await check.press('Enter')
  await settle(result)
  await page.getByText(result.summary).waitFor()
  await show({ tasks: [{ ...task, assignmentVersion: 'b'.repeat(32) }] })
  await show()
  assert.equal(await page.getByText(result.summary).count(), 0)
  await check.press('Enter')
  await settle(result)
  await page.getByText(result.summary).waitFor()
  await show({}, { online: false })
  await show()
  assert.equal(await page.getByText(result.summary).count(), 0)
  await check.press('Enter')
  await show({ workers: [{ ...worker, missionVersion: 'v2' }] })
  await settle(result)
  await check.waitFor()
  assert.equal(await page.getByText(result.summary).count(), 0)
  await check.focus()
  await page.keyboard.down('Space')
  await show(replace({ id: 'new-attempt' }))
  await page.keyboard.up('Space')
  assert.deepEqual(await calls(), Array(3).fill({ type: 'readRecovery', data: scope }))
})

test('a verified active thread pauses Resume until another check in Task and Inbox', async (t) => {
  for (const kind of ['issue', 'task']) {
    const ui = await setup(t, kind)
    if (!ui) return
    const { page, button, settle } = ui
    await button('Check submission').click()
    assert.ok(await button('Resume').isDisabled())
    await settle({ ...report, threadActive: true, summary: 'Relay cannot identify the running submission.' })
    await page.getByText(/Wait for it to stop/).waitFor()
    assert.ok(await button('Resume').isDisabled())
    await button('Check again').click()
    await settle(report)
    await page.getByText(report.summary).waitFor()
    assert.ok(await button('Resume').isEnabled())
  }
})

test('limited submission history offers manual inspection of the original agent in Task and Inbox', async (t) => {
  const summary = 'Only 25 turns and 100 items can be checked. Inspect the conversation and checkout.'
  for (const kind of ['task', 'issue']) {
    const ui = await setup(t, kind)
    if (!ui) return
    const { page, button, show, settle, calls, worker } = ui
    const input = { id: scope.attempt, role: 'user', text: 'Ship docs', at: 100 }
    const other = { ...worker, id: 'another', codex: 'other', accountId: 'default', chat: [input] }
    const owner = { ...worker, chat: kind === 'task' ? [input] : [] }
    await show({ workers: [other, owner] })
    const conversation = button('Open original conversation')
    await button('Check submission').press('Enter')
    assert.equal(await conversation.count(), 0)
    await settle({ ...report, summary, truncated: true })
    const card = page.getByRole('region', { name: 'Turn recovery' })
    await card.getByText(summary).waitFor()
    assert.match(await card.innerText(), /Submission unconfirmed/)
    assert.doesNotMatch(await card.innerText(), /omitted|Matching Codex turn/)
    assert.equal(await button('Check again').count(), 0)
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.equal(
      await conversation.getAttribute('aria-describedby'),
      await card.getByText(summary).getAttribute('id'),
    )
    assert.ok(await conversation.evaluate((el) => document.activeElement === el))
    await page.keyboard.press('Enter')
    const expected = [
      { type: 'readRecovery', data: scope },
      { kind: 'thread', id: worker.id, ...(kind === 'task' && { source: scope.attempt }) },
    ]
    assert.deepEqual(await calls(), expected)
    await conversation.focus()
    await page.keyboard.down('Space')
    await show({ workers: [{ ...owner, missionVersion: 'v2' }, other] })
    await page.keyboard.up('Space')
    assert.ok(await button('Check submission').isVisible())
    assert.equal(await conversation.count(), 0)
    assert.deepEqual(await calls(), expected)
  }
})

test('late limits leave focus on the control the user chose during inspection', async (t) => {
  const ui = await setup(t, 'task')
  if (!ui) return
  const { button, page, settle } = ui
  await button('Check submission').press('Enter')
  const other = page.locator('.rd-body summary:visible').first()
  await other.focus()
  await settle({ ...report, truncated: true })
  await button('Open original conversation').waitFor()
  assert.ok(await other.evaluate((el) => document.activeElement === el))
})
