import assert from 'node:assert/strict'
import test from 'node:test'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const matched = 'Preview matched when saved'

function fixture() {
  const workers = ['a', 'b'].map((id) => ({ id, name: id, skin: 1, role: 'Developer', chat: [] }))
  const source = {
    id: 'from',
    worker: 'a',
    startedAt: 100,
    endedAt: 200,
    status: 'interrupted',
    cwd: '/fixture',
  }
  const task = { id: 'docs', worker: 'b', title: 'Publish docs', status: 'completed', at: 1, deps: [] }
  const api = { id: 'api', decision: true, revision: 1, text: 'Use UTC', at: 1 }
  const old = { id: 'old', decision: true, text: 'Old rule', at: 2 }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: source.cwd,
    workers,
    tasks: [task],
    issues: [],
    messages: [],
    events: [],
    brief: { goals: 'Initial plan', constraints: 'Offline', conventions: '' },
    notes: [api, old, { id: 'private', text: 'PRIVATE finding', at: 3 }],
  }
  const moveNote = { attempt: source.id, worker: 'b', remaining: 'Run tests', atMove: briefReceipt(p) }
  updateBrief(p, {
    expectedRevision: 1,
    goals: 'Adjusted plan',
    constraints: '',
    conventions: 'x'.repeat(500),
  })
  const edit = { ...api, revision: 2, text: 'Use ISO dates', history: [api] }
  const added = { id: 'new', decision: true, text: 'Show <em>time</em>', at: 4 }
  p.notes = [
    added,
    edit,
    { ...old, revision: 2, withdrawn: true, history: [{ ...old, revision: 1 }] },
    p.notes[2],
  ]
  const receipt = {
    id: 'receive',
    worker: 'b',
    status: 'completed',
    startedAt: 300,
    endedAt: 400,
    turn: 't',
    cwd: source.cwd,
    moveNote,
    brief: briefReceipt(p),
  }
  task.attempts = [source, receipt]
  updateBrief(p, { expectedRevision: 2, goals: 'PRIVATE later plan', constraints: '', conventions: '' })
  p.notes[1] = { ...api, revision: 3, text: 'PRIVATE later rule', history: [api, edit] }
  return { p, task, source, receipt, moveNote }
}

test('a confirmed continuation compares only the recorded versions, including decision-only changes', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, task, receipt, moveNote } = fixture()
  moveNote.previewMatched = true
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'task', id: task.id }])
  await show()
  await page.locator('summary').filter({ hasText: 'Run history (2)' }).press('Enter')
  const note = page.locator('.rd-evidence .rd-continuation-preview')
  const summary = note.locator(':scope > summary')
  assert.match(await summary.innerText(), /Shared context changed/)
  await summary.press('Space')
  const audit = note.locator('details')
  assert.equal(await audit.getByText('Initial plan').isVisible(), false)
  const match = audit.getByText(matched, { exact: true })
  assert.equal(await match.isVisible(), false)
  await audit.getByText('Compare shared context').press('Enter')
  assert.equal(await match.isVisible(), true)
  assert.equal(await page.getByText(matched, { exact: true }).count(), 1)
  const text = await audit.innerText()
  assert.match(text, /At reassignment · Brief v1[\s\S]+Initial plan[\s\S]+Offline/)
  assert.match(text, /At dispatch · Brief v2[\s\S]+Adjusted plan/)
  assert.match(text, /Changed\s+At reassignment · v1 · Use UTC\s+At dispatch · v2 · Use ISO dates/)
  assert.match(text, /No longer included\s+At reassignment · v1 · Old rule/)
  assert.match(text, /Added\s+At dispatch · v1 · Show <em>time<\/em>/)
  assert.doesNotMatch(await audit.textContent(), /PRIVATE|reviewed/i)
  assert.equal(await audit.locator('em').count(), 0)
  assert.ok(
    await audit.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await audit.getByRole('button', { name: 'Open decision' }).first().press('Enter')
  await audit.getByRole('button', { name: 'Open current brief' }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'brief', id: 'api' },
    { kind: 'brief' },
  ])

  moveNote.atMove.revision = receipt.brief.revision
  await show()
  assert.match(await summary.innerText(), /Shared context changed/)
  assert.match(await audit.innerText(), /Reassignment and dispatch · Brief v2/)
  assert.equal(await match.isVisible(), true)
  assert.doesNotMatch(await audit.innerText(), /Initial plan/)
  moveNote.atMove = receipt.brief
  await show()
  assert.doesNotMatch(await summary.innerText(), /Shared context changed/)
  assert.match(await audit.innerText(), /No version changes/)
  assert.doesNotMatch(await audit.innerText(), /Old rule|Use UTC|PRIVATE/)
  assert.equal(await match.isVisible(), true)

  // Neither matching versions nor another pending move proves this saved preview.
  task.moveNote = { ...moveNote }
  for (const value of [undefined, false, 'true', 1]) {
    moveNote.previewMatched = value
    await show()
    assert.equal(await match.count(), 0)
    assert.match(await audit.innerText(), /No version changes/)
  }
  assert.deepEqual(errors, [])
})

test('missing, ambiguous or malformed evidence never supplies a comparison from other sources', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const show = (mutate = () => {}) => {
    const data = fixture()
    data.moveNote.previewMatched = true
    mutate(data)
    return page.evaluate((args) => window.show(args), [data.p, { kind: 'task', id: data.task.id }])
  }
  await show()
  await page.getByText('Run history (2)').click()
  const note = page.locator('[data-attempt="receive"] .rd-continuation-preview')
  await note.locator(':scope > summary').click()
  const audit = note.locator('details')
  await audit.locator('summary').click()
  await show(({ p }) => {
    p.briefHistory.push(p.briefHistory[0])
    p.briefHistory[1].brief = { goals: { text: 'PRIVATE invalid' } }
    p.notes.push(p.notes[0])
    p.notes[1].history.push(p.notes[1].history[0])
    p.notes[2].history = []
  })
  assert.equal(await audit.getByText('This brief version is unavailable.').count(), 2)
  assert.equal(await audit.getByText('Decision text unavailable', { exact: true }).count(), 3)
  assert.match(await audit.innerText(), /Use ISO dates/)
  assert.doesNotMatch(await audit.textContent(), /Initial plan|Show <em>|Old rule|Use UTC|PRIVATE/)
  for (const change of [
    ({ moveNote }) => delete moveNote.atMove,
    ({ receipt }) => delete receipt.turn,
    ({ moveNote }) => (moveNote.worker = 'other'),
    ({ source }) => (source.status = 'completed'),
    ({ source }) => (source.endedAt = 'bad'),
    ({ p }) => p.workers.shift(),
    ({ p }) => p.workers.push(p.workers[0]),
    ({ task }) => task.attempts.shift(),
    ({ p, source }) => p.tasks.push({ id: 'other', attempts: [source] }),
    ({ receipt }) => delete receipt.brief,
    ({ receipt }) => (receipt.brief.decisions = [null]),
    ({ moveNote }) => moveNote.atMove.decisions.push({ id: 'api', revision: 2 }),
    ({ moveNote }) => (moveNote.atMove.decisions[0].revision = 3),
    ({ moveNote }) => (moveNote.atMove.revision = 3),
    ({ moveNote }) => (moveNote.atMove.revision = 0),
    ({ moveNote }) => (moveNote.atMove.decisions[0].id = 'bad id'),
  ]) {
    await show(change)
    assert.equal(await note.count(), 1)
    assert.doesNotMatch(
      await note.textContent(),
      /Compare shared context|Shared context changed|Preview matched|Initial plan|Adjusted plan|Use UTC|PRIVATE/,
    )
  }
  await show(({ moveNote }) => (moveNote.atMove.decisions = [{ id: 'private', revision: 1 }]))
  assert.match(await note.textContent(), /Decision text unavailable/)
  assert.doesNotMatch(await note.textContent(), /PRIVATE/)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('native turn IDs can repeat across profiles, but Relay attempt IDs must be unique', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, task, source, receipt } = fixture()
  source.accountId = p.workers[0].accountId = 'studio'
  receipt.accountId = p.workers[1].accountId = 'personal'
  source.turn = receipt.turn
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'task', id: task.id }])
  await show()
  await page.getByText('Run history (2)').click()
  const note = page.locator('[data-attempt="receive"] .rd-continuation-preview')
  await note.locator(':scope > summary').click()
  assert.match(await note.innerText(), /Delivery confirmed[\s\S]*Shared context changed/)
  await note.getByText('Compare shared context').click()
  assert.match(await note.innerText(), /Initial plan[\s\S]*Adjusted plan/)
  assert.doesNotMatch(await note.textContent(), /Preview matched/)

  // A duplicate local ID is ambiguous even if the other profile and native turn differ.
  p.tasks.push({ id: 'other', attempts: [{ ...source, id: receipt.id, turn: 'another' }] })
  await show()
  assert.match(await note.innerText(), /Source attempt unavailable/)
  assert.doesNotMatch(await note.textContent(), /Compare shared context|Initial plan|Adjusted plan/)
  assert.deepEqual(errors, [])
})

test('a guidance-only hold shows exactly the version matched at dispatch without claiming delivery on a lost turn', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, task, receipt, moveNote } = fixture()
  delete moveNote.remaining
  moveNote.holdForBrief = moveNote.previewMatched = true
  moveNote.confirmedBrief = structuredClone(receipt.brief)
  const show = () => page.evaluate((args) => window.show(args), [p, { kind: 'task', id: task.id }])
  await show()
  await page.getByText('Run history (2)').click()
  const note = page.locator('.rd-evidence .rd-continuation-preview')
  const summary = note.locator(':scope > summary')
  assert.match(await summary.innerText(), /Updated guidance confirmed · Brief v2/)
  await summary.press('Enter')
  await note.getByText('Compare shared context').press('Enter')
  assert.match(await note.innerText(), /Initial plan[\s\S]+Adjusted plan/)
  assert.doesNotMatch(await note.innerText(), /Note text unavailable|PRIVATE|Continuation note/)
  moveNote.confirmedBrief.decisions.reverse()
  await show()
  assert.match(await summary.innerText(), /Guidance check unverified/)
  delete moveNote.confirmedBrief
  moveNote.atMove = receipt.brief
  await show()
  assert.match(await summary.innerText(), /Guidance unchanged · Brief v2/)
  receipt.accountId = 'other'
  await show()
  assert.match(await summary.innerText(), /Guidance check unverified/)
  delete receipt.accountId
  delete receipt.turn
  await show()
  assert.match(await summary.innerText(), /Guidance check unverified[\s\S]*Turn unconfirmed/)
  assert.deepEqual(errors, [])
})
