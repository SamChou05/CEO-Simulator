import assert from 'node:assert/strict'
import test from 'node:test'
import { recordAnswer } from '../server/decisions.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject } from '../server/store.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const p = makeProject('Team', '/fixture', 'main')
  p.workers = ['A', 'B', 'C'].map((id, skin) => ({ id, skin, name: id, chat: [] }))
  p.tasks.push({ id: 'work', title: 'Rollout', worker: 'A', at: 1, status: 'completed', deps: [] })
  function answer(to, text) {
    const issue = {
      id: 'issue-' + to,
      message: 'q-' + to,
      kind: 'question',
      peerQuestion: true,
      worker: 'A',
      task: 'work',
      title: 'Which endpoint?',
      at: 3,
      closed: text,
    }
    p.issues.push(issue)
    p.messages.push(
      {
        id: issue.message,
        kind: 'question',
        from: 'A',
        to,
        task: 'work',
        text: issue.title,
        at: 2,
        state: 'acted',
        actedByUser: true,
        result: text,
      },
      {
        id: 'reply-' + to,
        kind: 'message',
        replyTo: issue.message,
        from: to,
        to: 'A',
        resume: 'work',
        text,
        at: 4,
        state: 'sent',
        createdByUser: true,
      },
    )
    return recordAnswer(p, p.workers[0], issue, text)
  }
  const blue = answer('B', 'Use /blue')
  const red = answer('C', 'Use /red')
  return { p, blue, red }
}

test('Brief distinguishes same-task questions by verified endpoints and developer authorship', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const { p, blue, red } = fixture()
  const show = (project = p, panel = { kind: 'brief', id: blue.id }) =>
    page.evaluate((args) => window.show(args), [project, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  const card = page.locator('.rd-suggest')
  const source = (name) =>
    page.getByRole('button', { name: name + ' · You answered · View source', exact: true })
  await show()
  await source('A asked B').press('Enter')
  await source('A asked C').press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'issue', id: blue.issue },
    { kind: 'issue', id: red.issue },
  ])

  const ordinary = structuredClone(p)
  const request = {
    id: 'direct',
    kind: 'question',
    title: 'When?',
    worker: 'A',
    at: 5,
    closed: 'Today',
    peerQuestion: false,
  }
  ordinary.issues.push(request)
  const direct = recordAnswer(ordinary, ordinary.workers[0], request, request.closed)
  await show(ordinary, { kind: 'brief', id: direct.id })
  await card.getByRole('button', { name: 'A · View source', exact: true }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'issue', id: request.id }])

  // Keep historical participants even after reassignment, archive, and revision.
  p.tasks[0].worker = 'C'
  p.workers[1].archived = true
  for (const w of p.workers) w.name = 'Engineer'
  p.workers.reverse()
  updateNote(p, { type: 'note', id: blue.id, expectedRevision: 1, text: 'Prefer /green' })
  updateNote(p, { type: 'deleteNote', id: red.id, expectedRevision: 1 })
  await show()
  assert.match(await card.innerText(), /Prefer \/green/)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await source('Engineer · A asked Engineer · B').click()
  await source('Engineer · A asked Engineer · C').click()
  const links = await events()
  assert.deepEqual(links, [
    { kind: 'issue', id: blue.issue },
    { kind: 'issue', id: red.issue },
  ])
  for (const [index, link] of links.entries()) {
    await show(p, link)
    const receipt = await page.locator('.modal').innerText()
    assert.match(receipt, /You recorded this answer/)
    assert.match(receipt, index ? /Sent to\s+Engineer · C/ : /Sent to\s+Engineer · B/)
    await page.getByRole('button', { name: 'View reply' }).press('Enter')
  }
  assert.deepEqual(await events(), [
    { kind: 'message', id: 'reply-B' },
    { kind: 'message', id: 'reply-C' },
  ])

  // A held key cannot follow a duplicate ID to an unrelated ordinary issue.
  await show()
  await source('Engineer · A asked Engineer · B').focus()
  await page.keyboard.down('Space')
  const collision = structuredClone(p)
  collision.issues.unshift({
    id: blue.issue,
    worker: 'A',
    kind: 'question',
    title: 'Another question',
    at: 1,
  })
  await show(collision)
  await page.keyboard.up('Space')
  assert.deepEqual(await events(), [])
  assert.equal(await card.getByRole('button', { name: /View source/ }).count(), 0)
  for (const change of [
    (p) => p.issues.push({ ...p.issues[0] }),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => p.messages.push({ ...p.messages[0] }),
    (p) => (p.issues[0].worker = 'C'),
    (p) => (p.messages[0].text = 'Different question'),
    (p) => (p.messages[1].from = 'C'),
    (p) => delete p.messages[0].actedByUser,
    (p) => (p.workers[0].chat[0].role = 'agent'),
    (p) => (p.notes.find((n) => n.issue === 'issue-B').text = 'Different rule'),
  ]) {
    const { p, blue } = fixture()
    change(p)
    await show(p, { kind: 'brief', id: blue.id })
    assert.match(await card.innerText(), /Source unavailable/)
    assert.equal(await card.getByRole('button', { name: /View source/ }).count(), 0)
    assert.equal(await source('A asked C').count(), 1)
  }
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})

test('a legacy split character stays traceable before and after correcting the decision', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, blue } = fixture()
  const [issue] = p.issues
  const q = p.messages[0]
  q.text = 'x'.repeat(98) + '🧭 Which endpoint?'
  issue.title = q.text.slice(0, 99) + '…'
  blue.text = issue.title + ' ' + issue.closed
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'brief', id: blue.id }])
  const source = page.getByRole('button', { name: 'A asked B · You answered · View source' })
  const warning = page.getByText(/incomplete character/)
  await show()
  await source.waitFor()
  await warning.waitFor()
  const before = blue.text
  updateNote(p, { type: 'note', id: blue.id, expectedRevision: 1, text: 'Use /blue for staging' })
  await show()
  await source.waitFor()
  assert.equal(await warning.count(), 0)
  assert.equal(blue.history[0].text, before)
  issue.title = q.text.slice(0, 97) + '…'
  await show()
  assert.equal(await source.count(), 0)
  assert.deepEqual(errors, [])
})
