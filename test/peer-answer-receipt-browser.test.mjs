import assert from 'node:assert/strict'
import test from 'node:test'
import { recordAnswer } from '../server/decisions.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { short } from '../server/turn-context.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture(text = 'Which endpoint?') {
  const p = makeProject('Team', '/fixture', 'main')
  p.workers = ['A', 'B', 'C'].map((id, skin) => ({
    id,
    skin,
    chat: [],
    name: id === 'C' ? 'Old specialist' : 'Engineer',
  }))
  const task = { id: 'work', worker: 'A', title: 'Build', at: 1, status: 'working', deps: [] }
  const question = {
    id: 'q',
    kind: 'question',
    from: 'A',
    to: 'B',
    task: task.id,
    at: 2,
    text,
    state: 'acted',
    actedByUser: true,
    result: 'Use /profile',
    actedAt: 5,
  }
  const issue = {
    id: 'issue',
    kind: 'question',
    peerQuestion: true,
    worker: 'A',
    task: task.id,
    at: 3,
    title: short(question.text),
    message: question.id,
    closed: question.result,
    reason: 'Old specialist ended the turn without answering. Respond to unblock the sender.',
  }
  const reply = {
    id: 'reply',
    kind: 'message',
    replyTo: question.id,
    from: 'B',
    to: 'A',
    at: 5,
    resume: task.id,
    text: question.result,
    state: 'received',
    receivedAt: 6,
    createdByUser: true,
  }
  p.tasks.push(task)
  p.issues.push(issue)
  p.messages.push(reply, question)
  const note = recordAnswer(p, p.workers[0], issue, issue.closed)
  return { p, issue, question, reply, note }
}

test('closed peer receipts verify both endpoints, reply, and the current decision independently', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const show = (p) => page.evaluate((p) => window.show([p, { kind: 'issue', id: 'issue' }]), p)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const text = () => page.locator('.modal').innerText()
  const { p, issue, question, reply, note } = fixture()
  await show(p)
  const initial = await text()
  assert.doesNotMatch(initial, /Old specialist|Respond to unblock|Needs you/)
  assert.match(initial, /Which endpoint\?/)
  assert.match(initial, /You recorded this answer/)
  assert.match(initial, /Reply · Received/)
  assert.match(initial, /Project decision · v1/)
  assert.equal(await page.getByRole('textbox').count(), 0)
  for (const label of ['Engineer · A', 'Engineer · B', 'Review message', 'View reply', 'View decision'])
    await button(label).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'thread', id: 'A', source: undefined },
    { kind: 'thread', id: 'B', source: undefined },
    { kind: 'message', id: question.id },
    { kind: 'message', id: reply.id },
    { kind: 'brief', id: note.id },
  ])
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))

  updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: 'Revised rule' })
  p.workers.reverse()
  await show(p)
  assert.match(await text(), /Revised · v2/)
  assert.match(await text(), /Use \/profile/)
  assert.doesNotMatch(await text(), /Revised rule/)
  updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 2 })
  await show(p)
  assert.match(await text(), /Withdrawn · v3/)
  await button('View decision').press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events.at(-1)), { kind: 'brief', id: note.id })

  await page.evaluate((p) => window.show([p, window.events.at(-1)]), p)
  assert.match(await page.locator('.rd-suggest').innerText(), /Withdrawn · v3/)

  // Receipt ack has the same exchange as Inbox resolve, without the note.
  p.notes = []
  await show(p)
  assert.equal(await button('View decision').count(), 0)
  assert.match(await text(), /No verified link to a project decision/)
  reply.createdByUser = question.actedByUser = false
  reply.state = 'sent'
  delete reply.receivedAt
  await show(p)
  assert.match(await text(), /Reply from Engineer · B/)
  assert.match(await text(), /Reply · Sent/)
  assert.doesNotMatch(await text(), /You recorded|Received/)
  p.workers.find((w) => w.id === 'A').queuePaused = true
  p.tasks[0].status = 'queued'
  await show(p)
  assert.match(await text(), /Reply · Queue paused/)
  reply.dismissed = true
  await show(p)
  assert.match(await text(), /Reply · Dismissed/)
  assert.equal(await button('View reply').count(), 1)

  p.messages = [question]
  Object.assign(question, {
    state: 'received',
    dismissed: true,
    dismissReason: 'The original task was reassigned.',
  })
  delete question.result
  delete question.actedAt
  delete question.actedByUser
  issue.closed = 'Reassigned'
  p.tasks[0].worker = 'C'
  await show(p)
  assert.match(await text(), /Question dismissed. The original task was reassigned./)
  assert.doesNotMatch(await text(), /Respond to unblock|You recorded|Reply from Engineer · B/)
  assert.equal(await button('Review message').count(), 1)
  assert.equal(await button('View reply').count(), 0)

  // Ordinary resolved questions can have an answer that looks like a fixed choice.
  delete issue.peerQuestion
  delete issue.message
  issue.reason = 'Original context'
  issue.closed = 'Dismiss'
  await show(p)
  assert.match(await text(), /Original context/)
  assert.match(await text(), /Response\s+Dismiss/)
  assert.equal(await page.evaluate(() => window.events.length), 6)
  assert.deepEqual(errors, [])
})

test('missing or conflicting links cannot attribute a closed peer answer to another source', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const show = (p) => page.evaluate((p) => window.show([p, { kind: 'issue', id: 'issue' }]), p)
  const count = (name) => page.getByRole('button', { name, exact: true }).count()
  for (const change of [
    ({ p, issue }) => p.issues.push({ ...issue, id: 'other' }),
    ({ p, reply }) => p.messages.push({ ...reply, id: 'other' }),
    ({ p, question }) => p.messages.unshift({ ...question, text: 'Other question' }),
    ({ p }) => p.workers.push({ ...p.workers[1], archived: true }),
    ({ p }) => p.tasks.push({ ...p.tasks[0] }),
    ({ reply }) => (reply.from = 'C'),
    ({ reply }) => (reply.createdByUser = false),
    ({ reply }) => (reply.resume = 'other'),
    ({ reply }) => (reply.text = 'Other answer'),
    ({ issue }) => (issue.worker = 'C'),
  ]) {
    const f = fixture()
    change(f)
    await show(f.p)
    assert.match(await page.locator('.modal').innerText(), /could not be verified/)
    assert.equal(await count('View reply'), 0)
    assert.equal(await count('Review message'), 0)
    assert.equal(await count('View decision'), 0)
  }
  for (const change of [
    ({ p, note }) => p.notes.push({ ...note, id: 'duplicate' }),
    ({ p, note }) => p.notes.push({ ...note, issue: 'another-issue' }),
    ({ note }) => (note.worker = 'C'),
    ({ note }) => (note.text = 'Unrelated current policy'),
    ({ note }) => (note.revision = 2),
    ({ p, note }) => {
      updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: 'Revised rule' })
      note.history[0].text = 'Unrelated earlier policy'
    },
    ({ p, note }) => {
      updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: 'Revised rule' })
      note.revision = 3
    },
    ({ p, note }) => {
      updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 1 })
      note.history[0].revision = 2
    },
    ({ note }) => (note.issue = 'another-issue'),
    ({ p }) => (p.workers[0].chat[0].text = 'Other answer'),
  ]) {
    const f = fixture()
    change(f)
    await show(f.p)
    assert.equal(await count('View reply'), 1)
    assert.equal(await count('View decision'), 0)
  }
  const { p, question } = fixture()
  p.messages = [question]
  await show(p)
  assert.equal(await count('View reply'), 0)
  assert.equal(await count('View decision'), 1)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('current work identifies the new owner separately from both archived peers', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, issue } = fixture('Which endpoint? '.repeat(9) + 'Keep the complete question.')
  p.workers[0].archived = p.workers[1].archived = true
  p.workers[2].name = 'Engineer'
  p.tasks[0].worker = 'C'
  p.workers.reverse()
  await page.evaluate((args) => window.show(args), [p, { kind: 'issue', id: issue.id }])
  const receipt = await page.locator('.modal').innerText()
  assert.match(receipt, /Keep the complete question/)
  assert.match(receipt, /Project decision · v1/)
  assert.match(receipt, /Asked by\s+Engineer · A/)
  assert.match(receipt, /Sent to\s+Engineer · B/)
  assert.match(receipt, /Current work[\s\S]*Engineer · C/)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.getByRole('button', { name: /Build/ }).press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [{ kind: 'task', id: 'work' }])
  assert.deepEqual(errors, [])
})

test('issue and message receipts distinguish a verified reply only from the shared decision', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const { p, issue, question, reply, note } = fixture()
  const show = async (panel = { kind: 'issue', id: issue.id }) => {
    await page.evaluate(([p, panel]) => window.show([p, panel, { projects: [p] }]), [p, panel])
    return page.locator('.modal').innerText()
  }
  const view = page.getByRole('button', { name: 'View decision', exact: true })
  p.notes = []
  issue.peerReply = { id: reply.id, decision: null }
  for (const panel of [undefined, { kind: 'message', id: question.id }, { kind: 'message', id: reply.id }]) {
    assert.match(await show(panel), /Reply only · No decision was added to the project brief/)
    assert.equal(await view.count(), 0)
  }
  // A decision with identical text for a different issue is unrelated.
  p.notes = [{ ...note, id: 'other', issue: 'elsewhere' }]
  assert.match(await show(), /Reply only/)
  p.notes = [note]
  assert.match(await show(), /Project decision status unconfirmed/)
  issue.peerReply.decision = note.id
  for (const panel of [undefined, { kind: 'message', id: question.id }, { kind: 'message', id: reply.id }]) {
    assert.match(await show(panel), /Shared as a project decision · v1/)
    await view.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'brief', id: note.id }])
  }
  updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: 'Revised rule' })
  const revised = await show()
  assert.match(revised, /Shared as a project decision · v1 · Revised · v2/)
  assert.ok(revised.includes(issue.closed) && !revised.includes(note.text))
  updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 2 })
  assert.match(await show(), /Shared as a project decision · v1 · Withdrawn · v3/)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  // A disappearing source must invalidate a focused decision link.
  await view.focus()
  await page.keyboard.down('Space')
  p.notes = []
  assert.match(await show(), /Project decision status unconfirmed/)
  await page.keyboard.up('Space')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('ambiguous exchange, invalid history and stale snapshots cannot establish an answer mode', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  async function uncertain(p) {
    await page.evaluate((p) => window.show([p, { kind: 'issue', id: 'issue' }]), p)
    const text = await page.locator('.modal').innerText()
    assert.match(text, /Project decision status unconfirmed/)
    assert.doesNotMatch(text, /Reply only|Shared as a project decision|View decision/)
  }
  for (const shared of [true, false]) {
    for (const change of [
      ({ p }) => (p.activityStale = true),
      ({ p }) => (p.storageHold = { id: 'pending', since: 1 }),
      ({ p }) => (p.notes = undefined),
      ({ p, issue }) => p.issues.push({ ...issue, id: 'other', message: 'elsewhere' }),
      ({ p, issue }) => p.notes.push({ id: 'group', decision: true, sources: [{ issue: issue.id }] }),
      ({ p, reply }) => p.messages.push({ ...reply, id: 'duplicate' }),
      ({ p, question }) => (p.messages = [question]),
      ({ p }) => p.workers.push({ ...p.workers[1] }),
      ({ question }) => delete question.actedByUser,
      ({ reply }) => delete reply.createdByUser,
      ({ reply }) => (reply.resume = 'different'),
      ({ issue }) => (issue.peerReply = null),
      ({ issue }) => delete issue.peerReply.decision,
      ({ issue }) => (issue.peerReply.id = 'other'),
      ({ issue }) => (issue.peerReply.decision = 'different'),
      ({ issue }) => (issue.peerReply.extra = 'invalid'),
    ]) {
      const f = fixture()
      if (!shared) f.p.notes = []
      f.issue.peerReply = { id: f.reply.id, decision: shared ? f.note.id : null }
      change(f)
      await uncertain(f.p)
    }
  }
  for (const change of [
    ({ p }) => (p.workers[0].chat[0].text = 'different'),
    ({ note }) => (note.text = null),
    ({ note }) => (note.withdrawn = 'false'),
    ({ note }) => (note.history[0].text = 'different'),
    ({ note }) => (note.history[1].revision = 7),
    ({ note }) => (note.history[1].text = null),
    ({ note }) => (note.history[1].at = 'invalid'),
    ({ note }) => note.history.reverse(),
    ({ note }) => note.history.pop(),
  ]) {
    const f = fixture()
    const { p, note, issue, reply } = f
    issue.peerReply = { id: reply.id, decision: note.id }
    updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: 'v2' })
    updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 2 })
    change(f)
    await uncertain(p)
  }
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})

test('paused queue identifies only verified historical replies across a batch and its later pages', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, issue, question, reply, note } = fixture()
  const [asker] = p.workers
  const [task] = p.tasks
  task.status = 'queued'
  asker.queuePaused = true
  reply.state = 'sent'
  delete reply.receivedAt
  issue.peerReply = { id: reply.id, decision: note.id }
  // Identical exchanges, including an ordinary reply-only answer, are distinct.
  const notes = [note]
  for (let n = 2; n <= 6; n++) {
    const q = { ...question, id: 'question-' + n }
    const m = { ...reply, id: 'reply-' + n, replyTo: q.id, at: reply.at + n }
    const i = { ...issue, id: 'issue-' + n, message: q.id }
    const decision = n === 2 ? null : recordAnswer(p, asker, i, i.closed)
    i.peerReply = { id: m.id, decision: decision?.id ?? null }
    notes.push(decision)
    p.issues.unshift(i)
    p.messages.unshift(m, q)
  }
  const show = (id) =>
    page.evaluate(
      ([p, panel]) => window.show([p, panel, { projects: [p] }]),
      [presentProject(p), { kind: id === task.id ? 'task' : 'message', id }],
    )
  const summary = page.locator('summary').filter({ hasText: 'Review queue' })
  const list = page.locator('details').filter({ has: summary })
  const body = page.locator('.rd-body')
  const resume = page.getByRole('button', { name: 'Resume agent queue' })
  const events = () => page.evaluate(() => window.events.splice(0))
  await show(question.id)
  assert.doesNotMatch(await body.innerText(), /historical repl/i)
  updateNote(p, { type: 'note', id: note.id, text: 'PRIVATE UPDATED RULE', expectedRevision: 1 })
  updateNote(p, { type: 'deleteNote', id: notes[5].id, expectedRevision: 1 })
  for (const id of [question.id, reply.id, task.id]) {
    await show(id)
    assert.ok(await resume.isEnabled())
    assert.match(await body.innerText(), /6 replies may arrive together/)
    assert.match(
      await body.innerText(),
      /2 historical replies · 1 revised decision · 1 withdrawn decision. Original text stays on record/,
    )
    if (!(await list.evaluate((el) => el.open))) await summary.press('Enter')
    assert.match(await list.innerText(), /Historical reply from You for Engineer.*Decision revised · v2/)
    const more = list.getByRole('button', { name: /Show more/ })
    if (await more.isVisible()) await more.press('Enter')
    assert.equal(await list.getByText(/Historical reply/).count(), 2)
    assert.doesNotMatch(await list.textContent(), /PRIVATE UPDATED RULE|Which endpoint|Use \/profile/)
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.deepEqual(await events(), [])
    await list
      .getByRole('button', { name: /Open receipt 6.*Historical reply.*Decision withdrawn · v2/ })
      .press('Enter')
    assert.deepEqual(await events(), [{ kind: 'message', id: 'reply-6' }])
  }
  // Missing or contradictory records cannot prove a change, even after review opened.
  p.notes = p.notes.filter((n) => n !== notes[5])
  await show(task.id)
  assert.match(await body.innerText(), /1 historical reply · 1 revised decision/)
  assert.doesNotMatch(await body.textContent(), /withdrawn/i)
  note.history[0].text = 'Unrelated'
  await show(task.id)
  assert.doesNotMatch(await body.textContent(), /historical repl|decision withdrawn|decision revised/i)
  assert.ok(await resume.isEnabled())
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})

test('the question author is independent of who answered on both sides of an escalation', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 640 })
  const { p, question, reply, issue } = fixture()
  question.createdByUser = true
  const show = async (project, id = issue.id) => {
    const panel = { kind: id === issue.id ? 'issue' : 'message', id }
    await page.evaluate(
      ([p, panel]) => window.show([p, panel, { projects: [p], online: true, signedIn: true }]),
      [project, panel],
    )
    const body = page.locator('.rd-body')
    assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    return body.innerText()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const pending = structuredClone(p)
  pending.notes = []
  pending.messages.shift()
  const [q] = pending.messages
  delete q.actedByUser
  delete q.actedAt
  delete q.result
  Object.assign(q, { state: 'received', receivedAt: 3 })
  delete pending.issues[0].closed
  pending.issues[0].answerVersion = 'a'.repeat(64)
  pending.tasks[0].assignmentVersion = 'b'.repeat(64)
  assert.match(await show(pending), /You asked on behalf of\s+Engineer · A\s+Sent to\s+Engineer · B/)
  await page.getByRole('textbox', { name: /Replies to Engineer · A on behalf of Engineer · B/ }).waitFor()
  await button('Review message').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: question.id }])
  assert.match(await show(pending, question.id), /You asked on behalf of Engineer · A/)
  await button('Answer question').press('Enter')
  await page.getByRole('textbox', { name: 'Reply to Engineer · A on behalf of Engineer · B' }).waitFor()
  assert.deepEqual(await events(), [])

  assert.match(await show(p), /You asked on behalf of\s+Engineer · A[\s\S]*You recorded this answer/)
  assert.match(
    await show(p, question.id),
    /You asked on behalf of Engineer \(A\)[\s\S]*You recorded this answer/,
  )
  await button('View reply').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: reply.id }])
  assert.match(
    await show(p, reply.id),
    /You answered on behalf of Engineer \(B\)[\s\S]*You asked on behalf of Engineer \(A\)/,
  )
  await button('View original question').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'message', id: question.id }])

  for (const value of [undefined, false, 'true']) {
    question.createdByUser = value
    for (const id of [issue.id, question.id, reply.id])
      assert.doesNotMatch(await show(p, id), /You asked on behalf of/)
  }
  question.createdByUser = true
  question.actedByUser = reply.createdByUser = false
  p.workers[0].name = 'Renamed'
  assert.match(await show(p), /You asked on behalf of\s+Renamed[\s\S]*Reply from Engineer/)
  const linked = await show(p, reply.id)
  assert.match(linked, /You asked on behalf of Renamed/)
  assert.doesNotMatch(linked, /You answered on behalf of/)
  p.workers.push({ ...p.workers[0] })
  for (const id of [issue.id, question.id, reply.id])
    assert.doesNotMatch(await show(p, id), /You asked on behalf of/)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
