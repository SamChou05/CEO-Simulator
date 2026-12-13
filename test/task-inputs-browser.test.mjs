import assert from 'node:assert/strict'
import test from 'node:test'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { revisionContinuation, resumeInstruction } from '../server/revision-input.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const queued = (id, text, to = 'Ben') => ({
  id,
  text,
  to,
  from: 'Cam',
  kind: 'message',
  state: 'sent',
  defer: true,
  at: 5,
})

async function setup(t) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const p = makeProject('Guide', '/docs', 'main')
  p.workers = ['Ada', 'Ben', 'Cam'].map((name, skin) => ({
    id: name,
    name,
    skin,
    role: 'Reviewer',
    missionVersion: name + '-v1',
    instructions: 'PRIVATE_INSTRUCTIONS',
    chat: [{ id: 'last', at: 2, role: 'agent', text: 'PRIVATE_HISTORY' }],
  }))
  p.brief.goals = 'Publish offline guide'
  p.briefRevision = 4
  p.notes = [
    { id: 'rule', decision: true, revision: 2, text: 'Keep examples local', at: 3 },
    { id: 'finding', text: 'PRIVATE_FINDING', at: 2 },
  ]
  const task = {
    id: 'guide',
    title: 'Check examples',
    status: 'queued',
    worker: 'Ben',
    at: 1,
    assignmentVersion: 'v1',
    deps: ['old', 'api'],
    decisionRefs: [{ id: 'rule', revision: 2 }],
    attempts: [
      { id: 'source', worker: 'Ada', turn: 'prior', startedAt: 2, endedAt: 3, status: 'interrupted' },
    ],
    moveNote: {
      attempt: 'source',
      worker: 'Ben',
      omitResults: ['old'],
      onlyDeferred: ['chosen'],
      atMove: { revision: 3, decisions: [] },
    },
  }
  const source = { worker: 'Cam', status: 'completed', deps: [], at: 1 }
  p.tasks = [
    task,
    { ...source, id: 'api', title: 'API', result: 'PRIVATE_PREFIX' + 'x'.repeat(3500) + 'API accepted 🧪' },
    { ...source, id: 'old', title: 'Legacy', result: 'PRIVATE_OMITTED' },
  ]
  p.messages = [
    queued('other', 'PRIVATE_UNSELECTED'),
    queued('chosen', 'Selected finding'),
    queued('previous', 'PRIVATE_PREVIOUS', 'Ada'),
  ]
  const show = () =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: task.id }, { projects: [p], online: true, signedIn: true }],
    )
  const toggle = page.getByText('Preview task inputs', { exact: true })
  const panel = page.getByRole('region', { name: 'Task inputs', exact: true })
  async function open() {
    await show()
    await toggle.press('Enter')
    await panel.waitFor()
    const summaries = panel.locator('summary')
    await summaries.filter({ hasText: 'Preview prerequisite results' }).press('Enter')
    await summaries.filter({ hasText: 'Queued messages for Ben' }).press('Enter')
  }
  const passive = async () => assert.deepEqual(await page.evaluate(() => window.events), [])
  return { p, task, show, toggle, panel, open, passive, page }
}

test('queued reassignment previews current shared inputs and only the selected excerpts and messages', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, show, panel, open, passive } = ui
  await open()
  await panel.getByText('Selected finding', { exact: true }).waitFor()
  await panel.getByText(/API accepted 🧪/).waitFor()
  const content = await panel.innerText()
  assert.match(content, /Current inputs for Ben.*can change before dispatch/s)
  assert.match(content, /Brief v4/)
  assert.match(content, /Publish offline guide/)
  assert.match(content, /Also required · v2/)
  assert.match(content, /Keep examples local/)
  assert.match(content, /R1 .*Omitted.*R2 .*Showing end only/s)
  assert.ok(content.includes(p.tasks[1].result.slice(-3500)))
  assert.doesNotMatch(await panel.textContent(), /PRIVATE_/)
  assert.equal(await panel.locator('input,textarea,select').count(), 0)
  assert.ok(
    await panel.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  p.messages.unshift(queued('late', 'PRIVATE_LATE'))
  p.briefRevision++
  p.brief.goals = 'Publish revised guide'
  await show()
  await panel.getByText('Publish revised guide', { exact: true }).waitFor()
  assert.match(await panel.innerText(), /Brief v5/)
  assert.match(await panel.innerText(), /Selected finding/)
  assert.doesNotMatch(await panel.textContent(), /PRIVATE_|Publish offline guide/)
  await passive()
})

test('interrupted work uses the current queue and hides the snapshot when it becomes stale', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, show, toggle, panel, open, passive } = ui
  task.status = 'interrupted'
  task.attempts.push({
    id: 'recipient',
    worker: 'Ben',
    turn: 'second',
    startedAt: 6,
    endedAt: 7,
    status: 'interrupted',
    moveNote: task.moveNote,
    deferred: ['chosen'],
    skippedDeferred: 1,
  })
  delete task.moveNote
  p.messages[1].state = 'received'
  p.messages[1].attempt = 'recipient'
  await open()
  await panel.getByText('PRIVATE_UNSELECTED', { exact: true }).waitFor()
  await panel.getByText('PRIVATE_OMITTED', { exact: true }).waitFor()
  assert.doesNotMatch(
    await panel.textContent(),
    /Selected finding|PRIVATE_PREVIOUS|PRIVATE_HISTORY|PRIVATE_INSTRUCTIONS/,
  )
  // Invalidate the open disclosures, without first closing or clearing their contents.
  p.activityStale = true
  await show()
  assert.doesNotMatch(
    (await panel.allTextContents()).join(''),
    /PRIVATE_|Publish offline guide|Keep examples local/,
  )
  delete p.activityStale
  await show()
  await panel.getByText('Publish offline guide', { exact: true }).waitFor()
  await toggle.press('Space')
  await panel.waitFor({ state: 'hidden' })
  await passive()
})

test('a preview cannot transfer to a mismatched assignee or ambiguous task', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, show, toggle, panel, open, passive } = ui
  await open()
  await panel.getByText('Selected finding', { exact: true }).waitFor()
  const unavailable = async () => {
    await show()
    assert.doesNotMatch(
      (await panel.allTextContents()).join(''),
      /PRIVATE_|API accepted|Selected finding|Publish offline guide/,
    )
  }
  task.moveNote.worker = 'Ada'
  await unavailable()
  task.moveNote.worker = task.worker
  p.workers.push({ ...p.workers[1] })
  await unavailable()
  p.workers.pop()
  p.tasks.push({ ...task })
  await unavailable()
  await ui.page.getByText('Item unavailable').waitFor()
  assert.equal(await toggle.count(), 0)
  p.tasks.pop()
  // The preview unmounted with the ambiguous task. A fresh selection is required.
  await open()
  for (const status of ['waiting', 'failed']) {
    task.status = status
    await show()
    await panel.getByText('Publish offline guide', { exact: true }).waitFor()
  }
  task.planOnly = true
  await show()
  assert.equal(await toggle.count(), 0)
  delete task.planOnly
  p.demo = true
  await show()
  assert.equal(await toggle.count(), 0)
  await passive()
})

test('a live queue preview never substitutes late arrivals or predicts a peer resume', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, panel, open, show, passive } = ui
  const first = p.messages[1]
  const second = queued('second', 'Another selection')
  p.messages.unshift(second)
  task.moveNote.onlyDeferred = [first.id, second.id]
  await open()
  const queue = panel.getByRole('region', { name: 'Queued messages for Ben' })
  await queue.waitFor()
  assert.deepEqual(await queue.locator('article > p.rd-copy').allTextContents(), [first.text, second.text])
  await queue.getByLabel('Inspect receipt for message 1').press('Enter')
  assert.match(await queue.innerText(), /Message ID · chosen/)

  first.withdrawnAt = 6
  p.messages.unshift(queued('late', 'PRIVATE_LATE'))
  await show()
  assert.deepEqual(await queue.locator('article > p.rd-copy').allTextContents(), [second.text])
  assert.match(await panel.innerText(), /1 of 2 selected/)
  assert.doesNotMatch(await panel.textContent(), /Selected finding|PRIVATE_|Message ID · chosen/)

  const hidden = async (reason) => {
    await show()
    assert.match(await panel.innerText(), reason)
    assert.equal(await panel.locator('summary').filter({ hasText: 'Queued messages for' }).count(), 0)
    assert.doesNotMatch(await panel.textContent(), /Selected finding|Another selection|PRIVATE_/)
  }
  second.dismissed = true
  await hidden(/None of the selected queued messages/)
  task.moveNote.onlyDeferred = ['late', 'late']
  await hidden(/selection unverified/i)
  delete task.moveNote.onlyDeferred
  task.moveNote.skipDeferred = true
  await hidden(/skips queued messages/i)

  // A peer answer resumes this task via a separate delivery path.
  delete task.moveNote.skipDeferred
  const question = {
    id: 'q',
    from: 'Ben',
    to: 'Cam',
    task: task.id,
    kind: 'question',
    text: 'Ready?',
    state: 'acted',
    result: 'PRIVATE_REPLY',
    at: 7,
  }
  const reply = {
    ...queued('reply', question.result),
    defer: false,
    replyTo: question.id,
    resume: task.id,
    at: 8,
  }
  p.messages.unshift(reply, question)
  await hidden(/peer reply/i)
  await passive()
})

test('a received result previews only its eligible messages and warns before a later unfiltered retry', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { task, p, panel, open, show, passive } = ui
  delete task.moveNote
  const intent = 'cross-project'
  const filter = { worker: task.worker, intent, onlyDeferred: ['chosen'] }
  task.handoff = {
    to: task.worker,
    intent,
    at: task.at,
    hash: 'f'.repeat(64),
    source: {
      project: 'other-project',
      task: 'original',
      worker: 'Owner',
      attempt: 'source',
      version: '1'.repeat(32),
      digest: '2'.repeat(64),
      start: 0,
      end: 6,
    },
  }
  task.evidence = { kind: 'result', text: 'Shared', edited: false }
  task.resultFilter = filter
  delete task.attempts
  await open()
  const dialog = ui.page.locator('.shade')
  const limit = dialog.getByRole('region', { name: 'Handoff message limit' })
  await limit.locator('summary').press('Enter')
  await limit.getByRole('button', { name: /Open receipt 1/ }).waitFor()
  await panel.getByText('Selected finding', { exact: true }).waitFor()
  assert.doesNotMatch(await panel.textContent(), /PRIVATE_UNSELECTED/)
  p.messages.find((m) => m.id === 'chosen').dismissed = true
  await show()
  await limit.getByText('Dismissed', { exact: true }).waitFor()
  await panel.getByText(/None of the selected/).waitFor()
  assert.doesNotMatch(await panel.textContent(), /Selected finding|PRIVATE_UNSELECTED/)
  task.resultFilter = { ...filter, intent: 'wrong-handoff' }
  await show()
  await panel.getByText(/selection unverified/i).waitFor()
  assert.equal(await limit.count(), 0)
  task.resultFilter = { worker: task.worker, intent, skipDeferred: true }
  await show()
  await panel.getByText(/skips queued messages/).waitFor()
  await limit.getByText(/No queued messages/).waitFor()
  const resultFilter = task.resultFilter
  delete task.resultFilter
  task.attempts = [
    {
      id: 'retry',
      worker: task.worker,
      turn: 'one',
      status: 'failed',
      startedAt: 7,
      endedAt: 8,
      skippedDeferred: 1,
      resultFilter,
    },
  ]
  task.status = 'failed'
  await show()
  await dialog.getByText(/Resume can receive queued messages/).waitFor()
  assert.equal(await limit.count(), 0)
  await passive()
})

test('the saved Codex message matches dispatch with revision feedback and a one-time note', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, panel, show, passive } = ui
  const current = 'Confirm the revised schema.\nKeep the example. 🧪'
  task.continuation = revisionContinuation(current)
  task.moveNote.remaining = 'Use only the reviewed capacity.'
  task.context = 'Separate context from the new message'
  p.workers[1].codex = 'existing'
  p.workers[2].name = 'Ben'
  await show()
  await ui.toggle.press('Enter')
  await panel
    .getByText(/Ben · Ben/)
    .first()
    .waitFor()
  const toggle = panel.locator('summary').filter({ hasText: 'New message to Codex' })
  await toggle.press('Enter')
  const preview = panel.getByRole('region', { name: 'New message to Codex' })
  const message = preview.locator('p')
  await message.waitFor()
  // Observe a same-owner edit without closing either disclosure.
  task.title = 'Check the new examples'
  await show()
  const text = await message.textContent()
  assert.ok(text.includes(task.title))
  assert.ok(text.includes(resumeInstruction))
  assert.ok(text.includes(current))
  assert.equal(text.split(task.moveNote.remaining).length, 2)
  assert.match(text, /1 prerequisite result omitted/)
  assert.doesNotMatch(text, /PRIVATE_|Separate context|Selected finding|Publish offline guide|Check examples/)
  assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await passive()

  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  client.emit('ready')
  await flush()
  assert.equal(starts.length, 1)
  assert.equal(starts[0].threadId, 'existing')
  assert.equal(starts[0].input[0].text, text)
})

test('retry shows only new input and withholds it on a peer reply, stale data or a profile conflict', async (t) => {
  const ui = await setup(t)
  if (!ui) return
  const { p, task, panel, show, open, passive } = ui
  task.status = 'failed'
  task.continuation = resumeInstruction
  task.attempts.push({
    id: 'previous',
    status: 'failed',
    worker: 'Ben',
    turn: 'old-turn',
    startedAt: 6,
    endedAt: 7,
    moveNote: { ...task.moveNote, remaining: 'PRIVATE_PREVIOUS_NOTE' },
  })
  delete task.moveNote
  await open()
  const summary = panel.locator('summary').filter({ hasText: 'New message to Codex' })
  await summary.press('Space')
  const preview = panel.getByRole('region', { name: 'New message to Codex' })
  await preview.waitFor()
  assert.equal(await preview.locator('p').textContent(), task.title)
  assert.doesNotMatch(await preview.textContent(), /PRIVATE_|Inspect the previous attempt/)
  p.messages.unshift({ ...queued('reply', 'PRIVATE_REPLY'), defer: false, resume: task.id })
  await show()
  assert.equal(await summary.count(), 0)
  assert.doesNotMatch(await panel.textContent(), /PRIVATE_REPLY|PRIVATE_PREVIOUS_NOTE/)
  p.messages.shift()
  await show()
  await summary.press('Enter')
  await preview.waitFor()
  p.activityStale = true
  await show()
  assert.equal(await summary.count(), 0)
  assert.doesNotMatch(await panel.textContent(), /Check examples/)
  delete p.activityStale
  p.workers[1].threadAccountMismatch = true
  await show()
  assert.equal(await summary.count(), 0)
  delete p.workers[1].threadAccountMismatch
  p.workers[1].accountId = 'other'
  await show()
  await panel.getByText(/Check the receiving account/).waitFor()
  assert.equal(await summary.count(), 0)
  p.workers[1].provider = 'claude'
  await show()
  assert.equal(await summary.count(), 0)
  await passive()
})
