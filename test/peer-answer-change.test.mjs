import assert from 'node:assert/strict'
import test from 'node:test'
import { recordAnswer } from '../server/decisions.mjs'
import { nextDelivery } from '../server/delivery.mjs'
import { answerSources } from '../server/peer-answer-source.mjs'
import { updateNote } from '../server/project-notes.mjs'
import { makeProject } from '../server/store.mjs'
import { messageText } from '../server/turn-context.mjs'

function fixture(legacy) {
  const p = makeProject('Routes', '/fixture', 'main')
  const asker = { id: 'A', name: 'Engineer', chat: [] }
  p.workers.push(asker, { id: 'B', name: 'Engineer', chat: [] })
  const q = {
    id: 'q',
    from: 'A',
    to: 'B',
    kind: 'question',
    state: 'acted',
    text: 'Route?',
    actedByUser: true,
    result: '/old',
  }
  const reply = {
    id: 'r',
    from: 'B',
    to: 'A',
    kind: 'message',
    state: 'sent',
    replyTo: q.id,
    createdByUser: true,
    text: q.result,
  }
  const issue = {
    id: 'i',
    kind: 'question',
    peerQuestion: true,
    worker: q.from,
    message: q.id,
    title: q.text,
    closed: q.result,
  }
  p.messages.push(reply, q)
  p.issues.push(issue)
  const note = recordAnswer(p, asker, issue, q.result)
  if (!legacy) issue.peerReply = { id: reply.id, decision: note.id }
  updateNote(p, { type: 'note', id: note.id, expectedRevision: 1, text: '/new' })
  return { p, asker, q, reply, issue, note }
}

test('an explicit reply-only receipt cannot adopt a conflicting shared decision', () => {
  const { p, reply, issue } = fixture(false)
  issue.peerReply.decision = null
  assert.equal(answerSources(p).peer(issue).outcome, 'unconfirmed')
  assert.equal(answerSources(p).changed(reply), undefined)
  p.notes = []
  assert.equal(answerSources(p).peer(issue).outcome, 'reply')
  assert.doesNotMatch(messageText(p, reply), /Historical answer/)
})

for (const legacy of [true, false]) {
  const label = legacy ? 'legacy exchange' : 'recorded outcome'
  test(label + ' warns on the exact answer without inferring a missing outcome', () => {
    const { p, reply, issue, note } = fixture(legacy)
    const sources = answerSources(p)
    assert.equal(sources.peer(issue).outcome, legacy ? undefined : 'shared')
    assert.equal(sources.changed({ ...reply }), undefined)
    assert.equal(sources.changed(reply).id, note.id)
    assert.match(messageText(p, reply), /Historical answer.*revised.*v2/)
    reply.failed = true
    assert.equal(sources.changed(reply), undefined)
    assert.equal(nextDelivery(p, reply.to), undefined)
    reply.failed = false
    assert.equal(nextDelivery(p, reply.to), reply)
    updateNote(p, { type: 'deleteNote', id: note.id, expectedRevision: 2 })
    assert.match(messageText(p, reply), /Historical answer.*withdrawn.*v3/)
    p.notes = []
    assert.equal(answerSources(p).peer(issue).outcome, legacy ? undefined : 'unconfirmed')
    assert.equal(answerSources(p).changed(reply), undefined)
  })

  test(label + ' ignores conflicting identities, authors and broken decision history', () => {
    for (const damage of [
      ({ p, reply }) => p.messages.push({ ...reply, id: 'second' }),
      ({ p, reply }) => p.messages.push({ ...reply, replyTo: 'elsewhere' }),
      ({ p, asker }) => p.workers.push({ ...asker, archived: true }),
      ({ p, issue }) => p.issues.push({ ...issue, id: 'second' }),
      ({ p, issue }) => p.issues.push({ ...issue, message: 'other' }),
      ({ p, note }) => p.notes.push({ ...note, id: 'other' }),
      ({ p, reply }) => p.issues.push({ id: 'other', peerReply: { id: reply.id, decision: null } }),
      ({ p, note }) => p.issues.push({ id: 'other', peerReply: { id: 'second', decision: note.id } }),
      ({ p, note }) => p.notes.push({ ...note, issue: 'other' }),
      ({ p, issue }) => p.notes.push({ id: 'group', sources: [{ issue: issue.id }] }),
      ({ asker }) => asker.chat.push({ ...asker.chat[0] }),
      ({ asker }) => (asker.chat[0].role = 'agent'),
      ({ asker }) => (asker.chat[0].text = '/other'),
      ({ reply }) => (reply.createdByUser = false),
      ({ reply }) => (reply.defer = true),
      ({ reply }) => (reply.dismissed = true),
      ({ reply }) => (reply.withdrawnAt = 3),
      ({ reply }) => (reply.kind = 'handoff'),
      ({ reply }) => (reply.from = 'A'),
      ({ reply }) => (reply.resume = 'other'),
      ({ q }) => (q.failed = true),
      ({ q }) => (q.defer = true),
      ({ q }) => delete q.actedByUser,
      ({ note }) => (note.worker = 'B'),
      ({ note }) => (note.issue = 'unrelated'),
      ({ note }) => (note.history[0].text = 'Unrelated /old'),
      ({ note }) => (note.history[0].revision = 2),
      ({ note }) => (note.history[0].at = -1),
      ({ note }) => (note.withdrawn = true),
      ({ note }) => (note.revision = 3),
    ]) {
      const f = fixture(legacy)
      damage(f)
      assert.equal(answerSources(f.p).changed(f.reply), undefined, String(damage))
      assert.doesNotMatch(messageText(f.p, f.reply), /Historical answer/, String(damage))
    }
  })
}
