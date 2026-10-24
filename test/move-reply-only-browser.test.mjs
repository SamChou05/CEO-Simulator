import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project() {
  const p = makeProject('Endpoints', '/fixture', 'main')
  p.workers = ['owner', 'api', 'next'].map((id, skin) => ({
    id,
    skin,
    name: id === 'api' ? 'Atlas' : 'Sky',
    role: 'Engineer',
    chat: [],
    codex: id === 'next' ? undefined : id,
    missionVersion: id + '-profile',
  }))
  p.tasks = [
    {
      id: 'guide',
      title: 'Implement endpoint',
      worker: 'owner',
      at: 1,
      deps: [],
      status: 'interrupted',
      assignmentVersion: 'v1',
      attempts: [
        { id: 'ask', worker: 'owner', turn: 'one', startedAt: 1, endedAt: 3, status: 'completed' },
        { id: 'delivery', worker: 'owner', turn: 'two', startedAt: 6, endedAt: 9, status: 'interrupted' },
      ],
    },
  ]
  const question = {
    id: 'q',
    kind: 'question',
    from: 'owner',
    to: 'api',
    task: 'guide',
    text: 'Which route?',
    state: 'acted',
    actedByUser: true,
    result: 'Use /coral-471',
    at: 2,
    actedAt: 5,
  }
  const reply = {
    id: 'answer-id',
    kind: 'message',
    from: 'api',
    to: 'owner',
    text: question.result,
    replyTo: question.id,
    resume: 'guide',
    state: 'received',
    attempt: 'delivery',
    receivedAt: 7,
    createdByUser: true,
    at: 5,
  }
  p.messages = [reply, question]
  p.issues = [
    {
      id: 'issue',
      kind: 'question',
      peerQuestion: true,
      worker: 'owner',
      task: 'guide',
      title: question.text,
      message: question.id,
      closed: reply.text,
      peerReply: { id: reply.id, decision: null },
      at: 4,
    },
  ]
  return p
}

const snapshot = (p) => ({ projects: [p], online: true, signedIn: true })
const review = (page) => page.getByRole('group', { name: 'Reply-only answers' })

for (const editing of [false, true]) {
  test(
    (editing ? 'Edit' : 'Reassign') + ' links only a verified received reply and leaves it out of the move',
    async (t) => {
      const ui = await detailsPage(t)
      if (!ui) return
      const { page, errors } = ui
      await page.setViewportSize({ width: 320, height: 640 })
      await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
      const p = project()
      const show = (project) =>
        page.evaluate(
          (s) => window.show([s.projects[0], { kind: 'task', id: 'guide' }, s]),
          snapshot(project),
        )
      const events = () => page.evaluate(() => window.events.splice(0))
      const button = (name) => page.getByRole('button', { name, exact: true })
      const box = review(page)
      await show(p)
      await button(editing ? 'Edit' : 'Reassign').click()
      assert.equal(await box.count(), 0)
      await page.getByRole('combobox', { name: editing ? /^Assign to/ : 'Reassign to' }).selectOption('next')
      assert.match(await box.innerText(), /won’t forward this reply-only answer to Sky · next/)
      assert.doesNotMatch(await box.innerText(), /coral|Which route/)
      assert.ok(await box.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await box.getByRole('button', { name: 'Review your answer to Sky · owner · Run 2' }).press('Enter')
      assert.deepEqual(await events(), [{ kind: 'message', id: 'answer-id', returnToMove: true }])

      if (!editing) {
        for (const invalidate of [
          (s) => (s.activityStale = true),
          (s) => (s.storageHold = true),
          (s) => delete s.issues[0].peerReply,
          (s) => (s.issues[0].peerReply.decision = 'shared'),
          (s) => (s.messages[0].state = 'sent'),
          (s) => (s.messages[0].resume = 'elsewhere'),
          (s) => (s.messages[0].receivedAt = 20),
          (s) => (s.tasks[0].attempts[1].deliveries = ['answer-id', 'answer-id']),
          (s) => (s.tasks[0].attempts[1].deferred = ['answer-id']),
          (s) => (s.messages[0].failed = true),
          (s) => (s.tasks[0].attempts[1].deliveries = ['other']),
          (s) => {
            const run = { ...s.tasks[0].attempts[1], id: 'other-run', turn: 'other-turn' }
            s.tasks.push({ ...s.tasks[0], id: 'other', attempts: [run] })
            s.issues[0].task = s.messages[1].task = s.messages[0].resume = 'other'
            s.messages[0].attempt = run.id
          },
          (s) => s.messages.push({ ...s.messages[0] }),
          (s) => s.tasks.push({ ...s.tasks[0], id: 'other' }),
          (s) => (s.tasks[0].attempts[1].worker = 'api'),
          (s) => (s.workers[2].codex = 'owner'),
        ]) {
          const other = structuredClone(p)
          invalidate(other)
          await show(other)
          assert.equal(await box.count(), 0, String(invalidate))
          await show(p)
          assert.equal(await box.count(), 1)
        }
      }
      await button(editing ? 'Save changes' : 'Reassign task').click()
      const sent = await events()
      assert.equal(sent.length, 1)
      const [{ type, data }] = sent
      assert.equal(type, editing ? 'editTask' : 'reassign')
      assert.equal(data.worker, 'next')
      assert.equal(data.id, 'guide')
      assert.equal(data.expectedReplyDismissal, undefined)
      assert.equal(data.moveNote, undefined)
      assert.doesNotMatch(JSON.stringify(data), /coral|answer-id|Which route/)
      assert.deepEqual(errors, [])
    },
  )
}

test('A second move keeps earlier replies on this task except the destination’s own', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = project()
  const task = p.tasks[0]
  const [reply, question] = p.messages
  // The same native ID on a different account is a distinct conversation.
  p.workers[0].accountId = 'work'
  for (const run of task.attempts) run.accountId = 'work'
  reply.state = 'acted'
  reply.actedAt = 8
  task.worker = 'next'
  task.attempts.push(
    { id: 'ask-again', worker: 'next', turn: 'three', startedAt: 10, endedAt: 12, status: 'completed' },
    { id: 'another-run', worker: 'next', turn: 'four', startedAt: 15, endedAt: 18, status: 'interrupted' },
  )
  p.workers.push({
    ...p.workers[2],
    id: 'final',
    codex: 'owner',
    name: 'Sam',
    missionVersion: 'final-profile',
  })
  p.messages.unshift(
    {
      ...reply,
      id: 'second',
      to: 'next',
      replyTo: 'q2',
      attempt: 'another-run',
      at: 14,
      state: 'received',
      receivedAt: 16,
      actedAt: undefined,
    },
    { ...question, id: 'q2', from: 'next', at: 11, actedAt: 14 },
  )
  p.issues.unshift({
    ...p.issues[0],
    id: 'issue2',
    worker: 'next',
    message: 'q2',
    at: 13,
    peerReply: { id: 'second', decision: null },
  })
  await page.evaluate((s) => window.show([s.projects[0], { kind: 'task', id: 'guide' }, s]), snapshot(p))
  await page.getByRole('button', { name: 'Reassign', exact: true }).click()
  const picker = page.getByRole('combobox', { name: 'Reassign to' })
  await picker.selectOption('final')
  const box = review(page)
  assert.equal(await box.getByRole('button').count(), 2)
  await box.getByRole('button', { name: /Sky · owner · Run 2/ }).click()
  await box.getByRole('button', { name: /Sky · next · Run 4/ }).click()
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'message', id: 'answer-id', returnToMove: true },
    { kind: 'message', id: 'second', returnToMove: true },
  ])
  await picker.selectOption('owner')
  assert.equal(await box.getByRole('button').count(), 1)
  assert.ok(
    await box
      .getByRole('button', { name: 'Review your answer to Sky · next · Run 4', exact: true })
      .isVisible(),
  )
  assert.deepEqual(errors, [])
})

test('Back and Close from the exact answer return to the unfinished move', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for workspace tests')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.request().url() === 'https://relay.invalid/'
      ? route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
      : route.abort(),
  )
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      set onmessage(cb) {
        window.publish = (s) => cb({ data: JSON.stringify(s) })
      }
      close() {}
    }
  })
  const output = await workspaceBundle({ production: true })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.waitForFunction(() => !!window.publish)
  await page.evaluate((s) => window.publish(s), snapshot(project()))
  await page.locator('header h1').waitFor()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('Implement endpoint')
  await page
    .getByRole('option')
    .filter({ hasText: 'Implement endpoint' })
    .filter({ hasText: 'Tasks' })
    .click()
  await button('Reassign').click()
  const picker = page.getByRole('combobox', { name: 'Reassign to' })
  await picker.selectOption('next')
  await page.locator('summary').filter({ hasText: 'Add continuation note' }).click()
  const draft = page.getByLabel('Remaining work', { exact: true })
  await draft.fill('Check the route')
  for (const action of ['Back', 'Close']) {
    await review(page).getByRole('button').press('Enter')
    await page.getByText(/Reply only · No decision/).waitFor()
    assert.match(await page.getByRole('dialog').innerText(), /Use \/coral-471/)
    await button(action).click()
    assert.equal(await draft.inputValue(), 'Check the route')
    assert.equal(await picker.inputValue(), 'next')
  }
  assert.deepEqual(errors, [])
})

test('A large review starts with the latest five one-time answers and pages back by keyboard', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = project()
  const task = p.tasks[0]
  const [reply, question] = p.messages
  const [issue] = p.issues
  const run = task.attempts[1]
  for (let i = 1; i < 27; i++) {
    const at = i * 10
    task.attempts.push({ ...run, id: 'd' + i, turn: 'turn' + i, startedAt: at + 6, endedAt: at + 9 })
    p.messages.unshift(
      { ...reply, id: 'r' + i, replyTo: 'q' + i, attempt: 'd' + i, at: at + 5, receivedAt: at + 7 },
      { ...question, id: 'q' + i, at: at + 1, actedAt: at + 5 },
    )
    p.issues.unshift({
      ...issue,
      id: 'i' + i,
      message: 'q' + i,
      peerReply: { id: 'r' + i, decision: null },
      at: at + 4,
    })
  }
  await page.evaluate((s) => window.show([s.projects[0], { kind: 'task', id: 'guide' }, s]), snapshot(p))
  await page.getByRole('button', { name: 'Reassign', exact: true }).click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption('next')
  const box = review(page)
  const more = box.getByRole('button', { name: /Show more answers/ })
  const links = box.getByRole('button', { name: /Review your answer/ })
  assert.equal(await links.count(), 5)
  assert.match(await more.innerText(), /22 earlier/)
  assert.match(await links.first().textContent(), /Run 24/)
  await more.press('Enter')
  assert.equal(await links.count(), 25)
  assert.ok(await links.first().evaluate((el) => document.activeElement === el))
  await more.press('Enter')
  assert.equal(await more.count(), 0)
  assert.ok(await links.first().evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'message', id: 'answer-id', returnToMove: true },
  ])
  assert.deepEqual(errors, [])
})
