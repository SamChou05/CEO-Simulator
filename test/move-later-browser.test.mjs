import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const message = (to) => ({
  id: 'message-' + to,
  from: 'Ada',
  to,
  defer: true,
  state: 'sent',
  at: 5,
  kind: 'message',
  text: 'Private queue ' + to,
})

async function setup(t, status = 'interrupted') {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const source = {
    id: 'source',
    worker: 'Ada',
    cwd: '/docs',
    turn: 'native',
    startedAt: 2,
    endedAt: 3,
    status,
    after: { revision: 'a'.repeat(40), branch: 'main', dirty: false },
  }
  const task = {
    id: 'guide',
    title: 'Publish guide',
    status,
    worker: 'Ada',
    assignmentVersion: 'v1',
    at: 1,
    deps: [],
    attempts: [source],
  }
  const p = {
    id: 'p',
    name: 'Guide',
    cwd: '/docs',
    branch: 'main',
    tasks: [task],
    notes: [],
    events: [],
    issues: [],
    messages: [message('Ben'), message('Cam')],
    workers: ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
      id: name,
      name,
      role: 'Developer',
      skin,
      chat: [],
      missionVersion: name + '-v1',
    })),
  }
  const show = (panel = { kind: 'task', id: task.id }) =>
    page.evaluate((args) => window.show(args), [p, panel])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const skip = page.getByRole('checkbox', { name: 'Leave queued messages for later', exact: true })
  const send = button('Reassign task')
  async function start() {
    await show()
    await button('Reassign').press('Enter')
    assert.equal(await skip.count(), 0)
    await select.selectOption('Ben')
  }
  async function submit() {
    assert.deepEqual(await page.evaluate(() => window.events), [])
    await send.press('Enter')
    const calls = await page.evaluate(() => window.events)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'reassign')
    assert.doesNotMatch(JSON.stringify(calls), /Private queue|message-Ben|message-Cam/)
    return calls[0].data
  }
  return { p, task, source, page, button, select, skip, send, start, show, submit }
}

test('a keyboard-only move can leave messages for later even when the queue drains before saving', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, page, start, skip, show, submit, button } = ui
  await start()
  assert.ok(!(await skip.isChecked()))
  const label = skip.locator('..')
  assert.match(await label.innerText(), /this attempt only.*later arrivals.*resume/s)
  assert.ok(
    await label.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  await skip.press('Space')
  await page.locator('summary').filter({ hasText: 'Add continuation note' }).press('Enter')
  await page.getByLabel('Completed work', { exact: true }).fill('Remove this text')
  await button('Remove note').press('Enter')
  p.messages = []
  await show()
  assert.ok(await skip.isChecked())
  assert.equal(await page.getByText(/Queued messages for/).count(), 0)
  assert.equal(await page.getByRole('region', { name: 'Continuation note preview' }).count(), 0)
  // Hold the response while a second activation is attempted.
  await page.evaluate(() => {
    window.events.push = function (event) {
      Array.prototype.push.call(this, event)
      return new Promise((resolve) => {
        window.release = resolve
      })
    }
  })
  const sent = await submit()
  assert.ok(await ui.send.isDisabled())
  await ui.send.evaluate((el) => el.click())
  assert.equal(await page.evaluate(() => window.events.length), 1)
  await page.evaluate(() => window.release())
  assert.equal(sent.worker, 'Ben')
  assert.deepEqual(sent.moveNote, { attempt: 'source', skipDeferred: true })
})

test('leaving messages for later composes with notes, omissions, evidence and required outcome review', async (t) => {
  const ui = await setup(t, 'failed')
  if (!ui) return
  const { p, task, source, page, skip, send, start, show, submit } = ui
  task.deps = ['api']
  p.tasks.push({
    id: 'api',
    title: 'API',
    status: 'completed',
    worker: 'Cam',
    at: 1,
    deps: [],
    result: 'Output',
  })
  source.unconfirmed = [{ kind: 'command', event: 'command', at: 2 }]
  await start()
  await skip.check()
  await page.locator('summary').filter({ hasText: 'Add continuation note' }).press('Enter')
  await page.getByLabel('Remaining work', { exact: true }).fill('Retest')
  await page.locator('summary').filter({ hasText: 'Preview prerequisite results' }).click()
  await page.getByRole('checkbox', { name: /Include R1 excerpt/ }).uncheck()
  await page.locator('summary').filter({ hasText: 'Attach prior checks' }).click()
  await page.getByRole('checkbox', { name: /Attempt 1 finish/ }).check()
  p.messages.unshift({ ...message('Ben'), id: 'later' })
  await show()
  assert.ok(await skip.isChecked())
  assert.ok(await send.isDisabled())
  await page.getByRole('region', { name: 'Unconfirmed actions' }).getByRole('checkbox').check()
  const { moveNote, reviewedOutcomes } = await submit()
  assert.ok(reviewedOutcomes)
  assert.equal(moveNote.skipDeferred, true)
  assert.equal(moveNote.remaining, 'Retest')
  assert.deepEqual(moveNote.omitResults, ['api'])
  assert.equal(moveNote.evidence[0].id, source.id)
})

test('recipient, profile and Relay attempt changes reset the option even when provider turn IDs repeat', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, source, skip, select, start, show, submit } = ui
  await start()
  await skip.check()
  await select.selectOption('Cam')
  assert.ok(!(await skip.isChecked()))
  await skip.check()
  p.workers[2].missionVersion = 'new'
  await show()
  assert.equal(await select.inputValue(), '')
  await select.selectOption('Cam')
  assert.ok(!(await skip.isChecked()))
  await skip.check()
  task.attempts.push({ ...source, id: 'replacement', startedAt: 6, endedAt: 7 })
  await show()
  assert.ok(!(await skip.isChecked()))
  const sent = await submit()
  assert.equal(sent.worker, 'Cam')
  assert.ok(!Object.hasOwn(sent, 'moveNote'))
})

test('ordinary moves, Edit, unverified queues and ineligible deliveries do not offer the option', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, button, page, skip, start, show } = ui
  p.messages = [
    { ...message('Ben'), defer: false },
    { ...message('Ben'), id: 'held', attempt: 'taken' },
    { ...message('Ben'), id: 'failed', failed: true },
  ]
  await start()
  assert.equal(await skip.count(), 0)
  p.messages = [message('Ben')]
  p.activityStale = true
  await show()
  assert.equal(await skip.count(), 0)
  delete p.activityStale
  task.attempts[0].planning = true
  await show()
  assert.equal(await skip.count(), 0)
  delete task.attempts[0].planning
  await button('Keep assignee').click()
  task.status = 'queued'
  await start()
  assert.equal(await skip.count(), 0)
  await button('Keep assignee').click()
  task.status = 'interrupted'
  await show()
  await button('Edit').click()
  await page.getByRole('combobox', { name: /^Assign to/ }).selectOption('Ben')
  assert.equal(await skip.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
})

test('skip-only pending state has no fabricated note and a consumed choice warns in task and Inbox', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, source, page, show } = ui
  const note = { attempt: source.id, worker: 'Ben', skipDeferred: true }
  Object.assign(task, { worker: 'Ben', moveNote: note, status: 'failed' })
  const pending = page.getByRole('region', { name: 'Pending reassignment options' })
  const warning = page.getByText(/Resume can receive queued messages/)
  await show()
  assert.match(await pending.innerText(), /leave queued messages for later.*before it starts/s)
  assert.doesNotMatch(await pending.innerText(), /continuation note/i)
  assert.equal(await warning.count(), 0)
  delete task.moveNote
  const last = {
    ...source,
    id: 'received',
    worker: 'Ben',
    status: 'failed',
    turn: undefined,
    startedAt: 4,
    endedAt: 5,
    moveNote: note,
    skippedDeferred: 0,
  }
  task.attempts.push(last)
  await show()
  assert.equal(await pending.count(), 0)
  assert.ok(await warning.isVisible())
  const issue = { id: 'issue', kind: 'failed', worker: 'Ben', task: task.id, title: 'Failed', at: 6 }
  p.issues.push(issue)
  await show({ kind: 'issue', id: issue.id })
  assert.ok(await warning.isVisible())
  task.attempts.push({ ...last, id: 'later', moveNote: undefined, skippedDeferred: undefined })
  await show()
  assert.equal(await warning.count(), 0)
  assert.deepEqual(await page.evaluate(() => window.events), [])
})
