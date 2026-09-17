import assert from 'node:assert/strict'
import test from 'node:test'
import { formatMoveNote } from '../server/move-note.mjs'
import { detailsPage } from './helpers/details-page.mjs'

test('continuation receipts stay with the receiving attempt through reviews and retries', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const agent = (id, name) => ({ id, name, skin: 1, role: 'Developer', chat: [] })
  const original = { ...agent('a', 'Ada'), archived: true, chat: [{ text: 'Private conversation' }] }
  const workers = [original, agent('b', 'Bea'), agent('c', 'Rio')]
  const source = {
    id: 'failed',
    worker: 'a',
    startedAt: 1000,
    endedAt: 2000,
    status: 'failed',
    cwd: '/fixture',
  }
  const moveNote = {
    worker: 'b',
    attempt: source.id,
    completed: 'Added imports.',
    remaining: 'Run the tests.\nReview <em>formatting</em>.',
    caution: 'Preserve ' + 'data-'.repeat(50),
  }
  const received = {
    ...source,
    id: 'received',
    worker: 'b',
    startedAt: 3000,
    endedAt: 4000,
    status: 'completed',
    turn: 'turn-b',
    moveNote,
  }
  const later = { ...source, id: 'retry', worker: 'c', startedAt: 7000, endedAt: 8000, turn: 'turn-c' }
  const issue = {
    id: 'review',
    worker: 'b',
    task: 'docs',
    kind: 'review',
    title: 'Review docs',
    at: 5000,
    closed: 'Accept result',
    acceptance: { at: 6000, attempt: received.id, decisions: [] },
  }
  const task = {
    id: issue.task,
    worker: later.worker,
    title: 'Publish docs',
    status: later.status,
    attempts: [source, received, later],
    at: 1,
    deps: [],
  }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: '/fixture',
    workers,
    tasks: [task],
    issues: [issue],
    messages: [],
    notes: [],
    events: [],
  }
  const show = (changes = {}, panel = { kind: 'issue', id: issue.id }) =>
    page.evaluate((args) => window.show(args), [{ ...p, ...changes }, panel])

  // The closed review only renders the reviewed run. Its source is in the task's full history.
  await show()
  await page.getByText('Run history (1)').click()
  const summary = page.locator('summary').filter({ hasText: 'Continuation note' })
  const receipt = page.locator('article details').filter({ has: summary })
  const text = receipt.locator('.rd-copy')
  assert.equal(await text.isVisible(), false)
  assert.match(await summary.innerText(), /Delivery confirmed/)
  await summary.press('Enter')
  assert.equal(await text.textContent(), formatMoveNote(moveNote))
  assert.equal(await receipt.locator('em').count(), 0)
  assert.match(await receipt.innerText(), /Ada · Archived/)
  assert.equal(
    await receipt.locator('time').getAttribute('datetime'),
    new Date(source.startedAt).toISOString(),
  )
  assert.doesNotMatch(await receipt.textContent(), /Private conversation|Rio/)
  assert.ok(await text.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  await show({ workers: workers.slice(1) })
  assert.match(await receipt.innerText(), /Agent unavailable/)
  for (const tasks of [
    [
      { ...task, attempts: [received, later] },
      { id: 'elsewhere', attempts: [source] },
    ],
    [task, { id: 'duplicate', attempts: [{ ...source, worker: later.worker }] }],
    [{ ...task, attempts: [{ ...source, endedAt: received.startedAt + 1 }, received, later] }],
  ]) {
    await show({ tasks })
    assert.match(await receipt.innerText(), /Source attempt unavailable/)
    assert.equal(await receipt.locator('time').count(), 0)
    assert.equal(await text.textContent(), formatMoveNote(moveNote))
  }

  const mismatch = { ...received, moveNote: { ...moveNote, worker: later.worker } }
  await show({ tasks: [{ ...task, attempts: [source, mismatch, later] }] })
  assert.match(await summary.innerText(), /Delivery unconfirmed/)
  assert.match(await text.textContent(), /destination does not match/)
  assert.doesNotMatch(await receipt.textContent(), /Added imports|Ada/)

  // A later confirmed turn cannot supply the missing acknowledgement.
  const interrupted = { ...received, status: 'interrupted', turn: undefined }
  await show({ tasks: [{ ...task, attempts: [source, interrupted, later] }] }, { kind: 'task', id: task.id })
  await page.getByText('Run history (3)').click()
  assert.equal(await summary.count(), 1)
  assert.match(await summary.innerText(), /Delivery unconfirmed/)
  await summary.press('Space')
  assert.equal(await text.textContent(), formatMoveNote(moveNote))
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('a move receipt separates the dispatched omission count from recorded task IDs', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const source = { id: 'prior', worker: 'a', startedAt: 100, endedAt: 200, status: 'failed', cwd: '/fixture' }
  const received = {
    ...source,
    id: 'receive',
    worker: 'b',
    turn: 'turn',
    startedAt: 300,
    endedAt: 400,
    status: 'interrupted',
  }
  const retry = { ...received, id: 'retry', turn: 'later', startedAt: 500, endedAt: 600 }
  const note = { attempt: 'prior', worker: 'b', omitResults: ['removed,<em>π</em>', 'x'.repeat(512), 'api'] }
  const current = {
    id: 'api',
    title: 'Different API task',
    result: 'Private current report',
    worker: 'a',
    status: 'completed',
    deps: [],
    at: 1,
  }
  const workers = ['a', 'b'].map((id) => ({ id, name: id, role: 'Developer', skin: 1, chat: [] }))
  async function show(moveNote, changes = {}) {
    const task = {
      id: 'docs',
      worker: 'b',
      title: 'Guide',
      status: 'interrupted',
      at: 1,
      deps: ['api'],
      attempts: [source, { ...received, moveNote, ...changes }, retry],
    }
    const p = {
      id: 'p',
      name: 'Guide',
      cwd: '/fixture',
      tasks: [task, current],
      workers,
      issues: [],
      events: [],
      messages: [],
      notes: [],
    }
    await page.evaluate((args) => window.show(args), [p, { kind: 'task', id: task.id }])
  }
  await show(note)
  await page.locator('summary').filter({ hasText: 'Run history (3)' }).press('Enter')
  const receipt = page.locator('[data-attempt="receive"] .rd-continuation-preview')
  const text = receipt.locator('.rd-copy')
  const ids = receipt.getByRole('list', { name: 'Omitted prerequisite task IDs' })
  assert.equal(await page.locator('.rd-evidence .rd-continuation-preview').count(), 1)
  await receipt.locator('summary').press('Space')
  await ids.waitFor()
  assert.equal(await text.textContent(), '3 prerequisite results omitted for this attempt only.')
  assert.deepEqual(await ids.getByRole('listitem').allTextContents(), note.omitResults)
  assert.match(await receipt.innerText(), /Only the count appears in the note/)
  assert.doesNotMatch(
    await receipt.innerText(),
    /Private current report|Different API task|Note text unavailable/,
  )
  assert.equal(await receipt.locator('em,button,a').count(), 0)
  assert.ok(
    await ids.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )

  const mixed = { ...note, remaining: 'Check the release.', omitResults: ['archived'] }
  await show(mixed, { turn: undefined })
  assert.match(await receipt.innerText(), /Delivery unconfirmed/)
  assert.equal(await text.textContent(), formatMoveNote(mixed))
  assert.deepEqual(await ids.getByRole('listitem').allTextContents(), ['archived'])

  // A malformed list cannot supply a count or IDs. Independent recorded text survives.
  for (const invalid of [
    null,
    'abc',
    [],
    ['a', 'a'],
    ['a', null],
    ['a', ''],
    ['a', 'b c'],
    ['a\0b'],
    ['x'.repeat(513)],
    ['\ud800'],
  ]) {
    await show({ ...mixed, omitResults: invalid })
    assert.equal(await ids.count(), 0)
    assert.match(await receipt.innerText(), /Omitted prerequisite task IDs unavailable/)
    assert.equal(await text.textContent(), formatMoveNote({ remaining: mixed.remaining }))
  }
  await show({ ...note, worker: 'a' })
  assert.equal(await ids.count(), 0)
  assert.match(await text.innerText(), /destination does not match/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
