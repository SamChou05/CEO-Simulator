import assert from 'node:assert/strict'
import test from 'node:test'
import { reserveDeferred } from '../server/deferred-messages.mjs'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const p = makeProject('Receipts', '/fixture', 'main')
  const sender = { id: 'dev', name: 'Dev', role: 'Developer', chat: [] }
  const recipient = { id: 'qa', name: 'Quinn', role: 'Reviewer', chat: [], accountId: 'work' }
  p.workers.push(sender, recipient)
  const message = {
    id: 'finding',
    from: sender.id,
    to: recipient.id,
    task: 'sender-task',
    at: 10,
    kind: 'handoff',
    text: 'Private finding',
    state: 'received',
    receivedAt: 310,
    defer: true,
  }
  p.messages.push(message)
  const run = {
    id: 'retry',
    worker: recipient.id,
    accountId: recipient.accountId,
    startedAt: 300,
    endedAt: 400,
    cwd: p.cwd,
    turn: 'native',
    status: 'completed',
  }
  reserveDeferred(run, [message])
  const task = {
    id: 'docs',
    title: 'Publish docs',
    worker: recipient.id,
    at: 20,
    status: 'completed',
    deps: [],
    attempts: [run],
  }
  p.tasks.push(task)
  return { p, task, run, message, sender, recipient }
}

const show = (page, p) => page.evaluate((data) => window.show(data), [p, { kind: 'task', id: 'docs' }])

test('a lost start keeps its unconfirmed receipt, but only the retry can show the later delivery', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, task, run, message, recipient } = fixture()
  const old = { ...run, id: 'lost', startedAt: 100, endedAt: 200, status: 'failed', turn: undefined }
  task.attempts = [old]
  task.status = 'failed'
  reserveDeferred(old, [message])
  Object.assign(message, { state: 'sent', failed: true, receivedAt: undefined })
  await show(page, p)
  await page.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  const first = page.locator('[data-attempt="lost"]')
  const pending = first.getByRole('button', {
    name: /Delivery unconfirmed · handoff from Dev · Private finding/,
  })
  await pending.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: message.id }])
  Object.assign(message, { dismissed: true, failed: false })
  await show(page, p)
  assert.ok(await pending.isVisible())

  // Resume clears the reservation until the next dispatch. Neither clearing
  // nor replacing it removes the deferred ID persisted on the first attempt.
  Object.assign(message, { dismissed: false, attempt: null })
  await show(page, p)
  assert.match(await first.innerText(), /Delivery unconfirmed/)
  assert.doesNotMatch(await first.innerText(), /Private finding/)
  task.attempts.push(run)
  task.status = 'completed'
  reserveDeferred(run, [message])
  Object.assign(message, { state: 'received', receivedAt: 310 })
  await show(page, p)
  assert.match(await first.innerText(), /Delivery unconfirmed/)
  assert.equal(await first.locator('button.rd-row').count(), 0)
  assert.doesNotMatch(await first.innerText(), /Private finding/)
  const second = page.locator('[data-attempt="retry"]')
  const received = second.getByRole('button', {
    name: 'Attached handoff from Dev · Private finding',
    exact: true,
  })
  await received.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: message.id }])

  // A failure after receipt does not invalidate it.
  run.status = 'failed'
  task.status = 'failed'
  await show(page, p)
  assert.ok(await received.isVisible())

  // A later acknowledgement and reassignment don't change the recipient.
  Object.assign(message, { state: 'acted', actedAt: 500 })
  run.status = 'interrupted'
  recipient.archived = true
  task.worker = 'dev'
  task.attempts.push({ ...run, id: 'other', worker: 'dev', accountId: undefined, deferred: undefined })
  await show(page, p)
  assert.ok(await received.isVisible())
  assert.equal(
    await page
      .locator('.rd-evidence')
      .getByText(/Private finding/)
      .count(),
    1,
  )
  assert.deepEqual(errors, [])
})

test('only exact project-local recipients and unambiguous records can expose attachment contents', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const article = page.locator('[data-attempt="retry"]')
  const original = fixture()
  // User-sent findings and worker handoffs may share one turn.
  const note = {
    ...original.message,
    id: 'note',
    from: undefined,
    createdByUser: true,
    kind: 'message',
    text: 'Key changed',
  }
  original.p.messages.push(note)
  delete original.run.accountId
  original.recipient.accountId = 'default'
  reserveDeferred(original.run, [original.message, note])
  original.p.workers.push({ ...original.sender, id: 'other', accountId: 'work' })
  await show(page, original.p)
  await page.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  assert.match(await article.innerText(), /Attached handoff from Dev \(dev\) · Private finding/)
  assert.match(await article.innerText(), /Attached message from You · Key changed/)

  // A retained timestamp on a pending retry is evidence of an earlier
  // delivery only. Its message receipt remains inspectable.
  Object.assign(note, { state: 'sent', receivedAt: 100 })
  await show(page, original.p)
  await article
    .getByRole('button', { name: 'Delivery unconfirmed · message from You · Key changed' })
    .press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: note.id }])

  for (const change of [
    ({ message }) => (message.to = 'other'),
    ({ message }) => (message.from = 'gone'),
    ({ message }) => (message.attempt = 'native'),
    ({ message }) => (message.defer = false),
    ({ message }) => (message.kind = 'question'),
    ({ message }) => (message.replyTo = 'request'),
    ({ message }) => (message.withdrawnAt = 50),
    ({ message }) => delete message.receivedAt,
    ({ message }) => (message.receivedAt = 200),
    ({ message }) => (message.receivedAt = 401),
    ({ run }) => delete run.turn,
    ({ run }) => delete run.accountId,
    ({ run, recipient }) => (run.accountId = recipient.accountId = ''),
    ({ run, message }) => (run.deliveries = [message.id]),
    ({ run }) => (run.accountId = 'other'),
    ({ run, message }) => run.deferred.push(message.id),
    ({ p, recipient }) => p.workers.push({ ...recipient, accountId: 'personal' }),
    ({ p, sender }) => p.workers.push({ ...sender }),
    ({ p, message }) => p.messages.push({ ...message, to: 'other' }),

    ({ p, task, run }) =>
      p.tasks.push({ ...task, id: 'other-task', attempts: [{ ...run, worker: 'other' }] }),
    ({ p, message, run }) => p.messages.push({ ...message, id: 'other-message', attempts: [run] }),
  ]) {
    const data = fixture()
    data.p.workers.push({ ...data.recipient, id: 'other', accountId: 'personal' })
    change(data)
    await show(page, data.p)
    const body = await article.textContent()
    assert.match(body, /Deferred attachment unverified|Delivery unconfirmed for this run/, String(change))
    assert.doesNotMatch(body, /Private finding|Attached handoff/, String(change))
    assert.equal(await article.locator('button.rd-row').count(), 0, String(change))
  }
  // An ambiguous task now withholds the entire panel, including all attachments.
  const duplicate = fixture()
  duplicate.p.tasks.push({ ...duplicate.task, attempts: [] })
  await show(page, duplicate.p)
  await page.getByText('Item unavailable').waitFor()
  assert.equal(await article.count(), 0)
  assert.doesNotMatch(await page.locator('.rd').innerText(), /Private finding|Attached handoff/)

  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('reviewed queue receipts agree in history, correspondence and the message panel', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  for (const change of [
    null,
    ({ run }) => (run.moveNote.onlyDeferred = ['different']),
    ({ run }) => run.moveNote.onlyDeferred.push('finding'),
    ({ run }) => delete run.skippedDeferred,
    ({ run }) => (run.skippedDeferred = 8),
    ({ run }) => delete run.moveNote,
    ({ run }) => (run.moveNote.skipDeferred = true),
    ({ task }) => (task.attempts[0].accountId = 'wrong'),
    ({ p, task }) => p.messages.push({ id: 'other', attempts: [task.attempts[0]] }),
    ({ task, run }) =>
      task.attempts.splice(1, 0, { ...run, id: 'prior', moveNote: undefined, deferred: undefined }),
  ]) {
    const data = fixture()
    const { p, task, run, message, sender } = data
    task.attempts.unshift({ id: 'original', worker: sender.id, startedAt: 20, endedAt: 50, status: 'failed' })
    run.moveNote = { worker: run.worker, attempt: 'original', onlyDeferred: ['gone', message.id] }
    run.skippedDeferred = 1
    change?.(data)
    const expected = change ? 0 : 1
    await show(page, p)
    const history = page.locator('[data-attempt="retry"]')
    assert.equal(await history.locator('button.rd-row').count(), expected, String(change))
    assert.equal(await page.locator('.rd-correspondence').count(), expected, String(change))
    await page.evaluate((data) => window.show(data), [p, { kind: 'message', id: message.id }])
    assert.equal(
      await page.getByRole('button', { name: 'Delivered with Publish docs' }).count(),
      expected,
      String(change),
    )
  }
  assert.deepEqual(errors, [])
})

test('a result handoff counts only its recorded selection and links the original recipient’s dispatch', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const original = fixture()
  const { p, task, run, message, sender } = original
  const source = {
    project: 'elsewhere',
    task: task.id,
    worker: run.worker,
    attempt: run.id,
    version: 'a'.repeat(32),
    digest: 'b'.repeat(64),
    start: 0,
    end: 4,
  }
  task.handoff = { source, to: run.worker, at: task.at, intent: 'send', hash: 'c'.repeat(64) }
  task.evidence = { kind: 'result', edited: false, text: 'Done' }
  run.resultFilter = { worker: run.worker, intent: 'send', onlyDeferred: ['gone', message.id] }
  run.skippedDeferred = 1
  // A new owner and a different pending queue cannot rewrite the receipt.
  task.worker = sender.id
  p.messages.push({
    ...message,
    id: 'later',
    state: 'sent',
    at: 600,
    attempt: undefined,
    receivedAt: undefined,
  })
  await show(page, p)
  await page.locator('summary').filter({ hasText: 'Run history (1)' }).press('Enter')
  const history = page.locator('[data-attempt="retry"]')
  assert.match(
    await history.innerText(),
    /Destination messages · 2 selected · 1 included at dispatch · 1 left for later/,
  )
  assert.doesNotMatch(await history.textContent(), /Continuation note|unconfirmed/)
  await history.getByRole('button', { name: 'Attached handoff from Dev · Private finding' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id: message.id }])

  for (const change of [
    null,
    ({ run }) => (run.resultFilter.intent = 'other'),
    ({ task }) => (task.evidence.edited = true),
    ({ task }) => delete task.handoff.source.attempt,
    ({ task, run }) => (run.resultFilter.worker = task.handoff.to = task.worker),
    ({ run }) => (run.resultFilter.onlyDeferred = ['later']),
    ({ run }) => delete run.skippedDeferred,
    ({ run }) => (run.accountId = 'other'),
    ({ run }) => (run.moveNote = { worker: run.worker, attempt: 'source', skipDeferred: true }),
    ({ task, run }) => task.attempts.unshift({ ...run, id: 'earlier', resultFilter: undefined }),
    ({ task, run }) => task.attempts.push({ ...run, id: 'duplicate' }),
    ({ p, run }) => p.messages.push({ id: 'collision', attempts: [run] }),
  ]) {
    const data = structuredClone(original)
    change?.(data)
    const expected = change ? 0 : 1
    await show(page, data.p)
    if (change) {
      assert.match(await history.textContent(), /Deferred message count unavailable/, String(change))
      assert.doesNotMatch(
        await history.textContent(),
        /Private finding|Continuation note|selected/,
        String(change),
      )
    }
    assert.equal(await page.locator('.rd-correspondence').count(), expected, String(change))
    await page.evaluate((data) => window.show(data), [data.p, { kind: 'message', id: message.id }])
    assert.equal(
      await page.getByRole('button', { name: 'Delivered with Publish docs' }).count(),
      expected,
      String(change),
    )
  }

  delete run.turn
  run.status = task.status = 'failed'
  Object.assign(message, { state: 'sent', failed: true, receivedAt: undefined })
  await show(page, p)
  assert.match(await history.textContent(), /1 included at dispatch · 1 left for later · Turn unconfirmed/)
  assert.match(await history.textContent(), /Delivery unconfirmed/)
  delete run.deferred
  delete message.attempt
  delete run.resultFilter.onlyDeferred
  run.resultFilter.skipDeferred = true
  run.skippedDeferred = 0
  await show(page, p)
  assert.match(await history.textContent(), /0 selected · 0 included at dispatch · 0 left for later/)
  assert.doesNotMatch(await history.textContent(), /Private finding|Continuation note/)
  assert.deepEqual(errors, [])
})
