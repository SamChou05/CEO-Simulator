import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoveNote } from '../server/move-note.mjs'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const p = makeProject('Queue', '/fixture', 'main')
  const worker = (id, accountId) => ({ id, name: id, accountId, role: 'Writer', chat: [] })
  p.workers = [worker('Ada', 'studio'), worker('Bo', 'personal')]
  p.workers[0].archived = true
  p.messages.push({
    id: 'private',
    to: 'Bo',
    at: 210,
    kind: 'message',
    state: 'sent',
    defer: true,
    text: 'PRIVATE queued text',
    createdByUser: true,
  })
  const brief = { revision: 1, decisions: [] }
  const source = {
    id: 'from',
    worker: 'Ada',
    accountId: 'studio',
    cwd: p.cwd,
    status: 'failed',
    startedAt: 100,
    endedAt: 200,
    turn: 'native',
  }
  const moveNote = {
    worker: 'Bo',
    attempt: source.id,
    atMove: brief,
    previewMatched: true,
    skipDeferred: true,
  }
  // Native IDs may coincide across accounts. The two Relay IDs must differ.
  const run = {
    id: 'receive',
    worker: 'Bo',
    accountId: 'personal',
    cwd: p.cwd,
    status: 'completed',
    startedAt: 300,
    endedAt: 400,
    turn: 'native',
    moveNote,
    brief,
    skippedDeferred: 2,
  }
  const task = {
    id: 'docs',
    title: 'Update docs',
    at: 1,
    worker: 'Bo',
    deps: [],
    status: 'completed',
    attempts: [source, run],
  }
  p.tasks.push(task)
  return { p, task, source, run, moveNote }
}

const show = (page, p) => page.evaluate((args) => window.show(args), [p, { kind: 'task', id: 'docs' }])
const compact = async (el) =>
  assert.ok(
    await el.evaluate(
      (node) => node.scrollWidth <= node.clientWidth + 1 && node.getBoundingClientRect().right <= innerWidth,
    ),
  )

test('the dispatch count survives a changed queue, a lost acknowledgement and a later retry', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const { p, task, run, moveNote } = fixture()
  await show(page, p)
  await page.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
  const receipt = page.locator('[data-attempt="receive"] .rd-continuation-preview')
  const summary = receipt.locator(':scope > summary')
  assert.match(await summary.innerText(), /2 messages left for later at dispatch/)
  await summary.press('Space')
  assert.match(await receipt.innerText(), /Ada · Archived/)
  assert.doesNotMatch(await receipt.textContent(), /Continuation note|Delivery|Note text|PRIVATE/)
  await receipt.getByText('Compare shared context').press('Enter')
  assert.match(await receipt.innerText(), /Preview matched when saved/)
  await compact(summary)
  await compact(receipt)

  // A later run cannot confirm this start or replace its historical count.
  p.messages = []
  task.attempts.push({
    ...run,
    id: 'retry',
    startedAt: 500,
    endedAt: 600,
    turn: 'later',
    moveNote: undefined,
    skippedDeferred: undefined,
  })
  Object.assign(run, { turn: undefined, status: 'interrupted' })
  await show(page, p)
  assert.match(await summary.innerText(), /2 messages left for later at dispatch/)
  assert.match(await summary.innerText(), /Turn unconfirmed/)
  assert.doesNotMatch(
    await receipt.textContent(),
    /Delivery|Continuation note|Compare shared context|Preview matched/,
  )
  assert.equal(await page.locator('.rd-evidence .rd-continuation-preview').count(), 1)

  // Zero is recorded even when the queue was empty. Developer content is
  // still represented exactly as formatted for the receiving turn.
  run.skippedDeferred = 0
  Object.assign(moveNote, { remaining: 'Run tests.', omitResults: ['old-dependency'] })
  await show(page, p)
  assert.match(await summary.innerText(), /0 messages left for later at dispatch/)
  assert.match(await summary.innerText(), /Delivery unconfirmed/)
  const copy = receipt.locator('p.rd-copy')
  assert.equal(await copy.textContent(), formatMoveNote(moveNote))
  assert.doesNotMatch(await copy.textContent(), /left for later|skipDeferred/)
  assert.deepEqual(await receipt.getByRole('listitem').allTextContents(), ['old-dependency'])
  await compact(receipt)
  run.skippedDeferred = 1
  run.turn = 'native'
  delete moveNote.remaining
  await show(page, p)
  assert.match(await summary.innerText(), /1 message left for later at dispatch/)
  assert.match(await summary.innerText(), /Delivery confirmed/)
  assert.equal(await copy.textContent(), '1 prerequisite result omitted for this attempt only.')
  delete moveNote.skipDeferred
  await show(page, p)
  assert.doesNotMatch(await receipt.textContent(), /left for later|Deferred message count/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('skipped counts require an exact move and cannot expose a conflicting deferred attachment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const article = page.locator('[data-attempt="receive"]')
  for (const change of [
    ({ run }) => delete run.skippedDeferred,
    ...[-1, 1.5, '2', null, 9, Number.MAX_SAFE_INTEGER + 1].map(
      (count) =>
        ({ run }) =>
          (run.skippedDeferred = count),
    ),
    ({ moveNote }) => (moveNote.skipDeferred = 'true'),
    ({ moveNote }) => (moveNote.worker = 'Ada'),
    ({ moveNote }) => (moveNote.attempt = 'native'),
    ({ source }) => (source.status = 'completed'),
    ({ source }) => (source.accountId = 'personal'),
    ({ run }) => (run.accountId = 'studio'),
    ({ p }) => p.workers.push({ ...p.workers[1], accountId: 'studio' }),
    ({ p, source }) => p.tasks.push({ id: 'other', attempts: [source] }),
    ({ p, run }) => p.messages.push({ ...p.messages[0], id: 'other', attempts: [run] }),
    ({ p, run }) => {
      run.deferred = ['private']
      Object.assign(p.messages[0], { attempt: run.id, state: 'received', receivedAt: 310 })
    },
  ]) {
    const data = fixture()
    change(data)
    await show(page, data.p)
    const text = await article.textContent()
    assert.match(text, /Deferred message count unavailable/, String(change))
    assert.doesNotMatch(text, /left for later|PRIVATE|Attached message|Continuation note/, String(change))
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
