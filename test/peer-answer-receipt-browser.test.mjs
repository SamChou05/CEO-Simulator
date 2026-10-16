import assert from 'node:assert/strict'
import test from 'node:test'
import { recordAnswer } from '../server/decisions.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject } from '../server/store.mjs'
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
