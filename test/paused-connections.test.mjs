import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/office/connections.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { connections, matchesStatus } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function fixture() {
  const kestrel = { id: 'K', name: 'Kestrel', queuePaused: true }
  const atlas = { id: 'A', name: 'Atlas' }
  const task = { id: 't', worker: 'K', title: 'Check API', status: 'queued', deps: [] }
  const question = {
    id: 'q',
    from: 'K',
    to: 'A',
    task: 't',
    kind: 'question',
    text: 'Ready?',
    state: 'acted',
    result: 'Yes',
    at: 1,
    actedAt: 2,
  }
  const answer = {
    id: 'answer',
    from: 'A',
    to: 'K',
    replyTo: 'q',
    resume: 't',
    kind: 'message',
    text: 'Yes',
    state: 'sent',
    at: 2,
  }
  const recent = {
    id: 'news',
    from: 'K',
    to: 'A',
    kind: 'message',
    state: 'received',
    text: 'Update',
    at: 3,
    receivedAt: 4,
  }
  const p = { workers: [kestrel, atlas], tasks: [task], issues: [], messages: [recent, answer, question] }
  const links = () => connections(p)[0].links
  const edge = () => links().find((l) => l.message === answer)
  return { p, kestrel, task, question, answer, links, edge }
}

test('the paused return trip leads its pair and opens its own receipt until the queue resumes', () => {
  const { p, kestrel, answer, links } = fixture()
  const original = structuredClone(p)
  const [reply, update, asked] = links()
  assert.equal(reply.state, 'Reply · Sent · Queue paused')
  assert.equal(reply.queuePaused, true)
  assert.equal(reply.reply, true)
  assert.equal(reply.message, answer)
  assert.deepEqual([reply.a, reply.b], ['A', 'K'])
  assert.deepEqual(reply.receipt, { state: 'sent', text: 'Sent' })
  assert.deepEqual(reply.target, { kind: 'message', id: answer.id })
  assert.equal(matchesStatus(reply, 'Open'), true)
  assert.equal(update.state, 'Message · Received')
  assert.equal(asked.state, 'Question · Acted on')
  assert.ok(!asked.queuePaused && !asked.reply && matchesStatus(asked, 'Acted on'))
  assert.deepEqual(p, original)
  kestrel.queuePaused = false
  assert.deepEqual(
    links().map((l) => l.state),
    ['Message · Received', 'Reply · Sent', 'Question · Acted on'],
  )
  assert.ok(links().every((l) => !l.queuePaused))
})

test('permissions keep priority, and pauses preserve real retry, queued and handoff labels', () => {
  const { p, answer, task, links, edge } = fixture()
  task.deps.push('upstream')
  p.tasks.push({ id: 'upstream', title: 'Implement API', worker: 'A', deps: [], status: 'blocked' })
  p.issues.push({ id: 'grant', worker: 'A', task: 'upstream', kind: 'permission', title: 'Allow?' })
  answer.receivedAt = 1
  answer.kind = 'handoff'
  const [permission, reply] = links()
  assert.deepEqual(permission.target, { kind: 'issue', id: 'grant' })
  assert.equal(reply.state, 'Handoff · Reply · Retry pending · Queue paused')
  assert.equal(reply.receipt.state, 'retry')
  p.messages = [answer]
  delete answer.replyTo
  delete answer.resume
  delete answer.receivedAt
  Object.assign(answer, { canWithdraw: true, withdrawalVersion: 'current' })
  assert.equal(edge().state, 'Handoff · Queued · Queue paused')
  assert.ok(!edge().reply)
})

test('no pause on reserved, held, failed, in-flight or ambiguous return deliveries', () => {
  for (const change of [
    ({ p }) => (p.activityStale = true),
    ({ answer }) => (answer.attempt = 'binding'),
    ({ answer }) => (answer.failed = true),
    ({ answer }) => (answer.state = 'received'),
    ({ answer }) => Object.assign(answer, { defer: true, reservedFor: 't' }),
    ({ answer }) => (answer.deliveryHold = 'ambiguous'),
    ({ kestrel }) => (kestrel.run = { task: 'other' }),
    ({ p }) => p.issues.push({ worker: 'K', kind: 'effort', message: 'answer' }),
    ({ p, task }) => p.tasks.push({ ...task, status: 'completed' }),
    ({ task }) => (task.waitReason = 'Review pending'),
  ]) {
    const f = fixture()
    change(f)
    assert.ok(
      f.links().every((l) => !l.queuePaused && !l.state.includes('Queue paused')),
      String(change),
    )
  }
  const { question, edge } = fixture()
  question.result = 'Different answer'
  assert.ok(!edge().reply)
  assert.doesNotMatch(edge().state, /Reply/)
})

test('a verified escalation leads newer pending traffic only in its own scope', () => {
  const { p, task, question, kestrel } = fixture()
  const mission = { id: 'release', goal: 'Ship API', at: 1, stages: [] }
  p.id = 'project'
  p.missions = [mission]
  task.at = 0
  task.status = 'waiting'
  kestrel.queuePaused = false
  delete question.result
  delete question.actedAt
  Object.assign(question, { state: 'received', receivedAt: 2 })
  const newer = { ...question, id: 'later', at: 4, receivedAt: 5 }
  p.messages = [newer, question]
  const issue = {
    id: 'review',
    at: 3,
    kind: 'question',
    peerQuestion: true,
    message: question.id,
    worker: question.from,
    task: task.id,
  }
  p.issues = [issue]
  const scope = { mission, tasks: new Set([task.id]), messages: new Set(p.messages.map((m) => m.id)) }
  const pair = (filter) => connections(p, [], filter)[0].links
  for (const [first, second] of [pair(), pair(scope)]) {
    assert.equal(first.message, question)
    assert.ok(first.inbox)
    assert.equal(first.state.startsWith('Question · Received'), true)
    assert.deepEqual(first.receipt, { state: 'reply', text: 'Answer in Inbox' })
    assert.deepEqual(first.target, { kind: 'message', id: question.id })
    assert.equal(second.message, newer)
    assert.ok(!second.inbox)
    assert.equal(second.receipt.text, 'Reply pending')
  }
  assert.deepEqual(connections(p, ['message']), [])
  for (const changed of [
    { ...scope, mission: { ...mission } },
    { ...scope, tasks: new Set() },
  ]) {
    assert.ok(!pair(changed).some((l) => l.inbox))
  }
  issue.closed = 'Use v2'
  assert.ok(!pair(scope).some((l) => l.inbox))
  assert.equal(pair(scope)[0].message, newer)
})
