import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'

const text = (input, role) =>
  input.filter((item) => item.role === role).flatMap((item) => item.content.map((part) => part.text))
const user = (input) => text(input, 'user').at(-1)
const question = 'How many labels fit on a sheet?'
const taskTitle = 'Print 109 labels. How many sheets are required?'
function readLookup(input) {
  const calls = input.filter((item) => item.type === 'function_call' && item.name === 'relay_lookup')
  assert.equal(calls.length, 1)
  const output = input.find(
    (item) => item.type === 'function_call_output' && item.call_id === calls[0].call_id,
  )
  return JSON.parse(output.output).entry
}
// The local provider chooses to look up the revision. Only the received
// warning identifies which decision to read. Compute from the tool result.
function response({ input }, n) {
  const message = user(input)
  if (n === 1) {
    assert.equal(message, taskTitle)
    return tool('relay_send', { to: 'Print', kind: 'question', text: question })
  }
  if (n === 2) return 'Waiting on Print.'
  if (n === 3) {
    assert.ok(message.endsWith(question))
    return '' // Deliberately fail to answer on the specialist's dedicated turn.
  }
  const replyId = message.match(/^Relay message from .+? \(ID ([^)]+)\)/)[1]
  const [, decision, v] = message.match(/Historical answer\. Decision (\S+) was revised to v(\d+)\./)
  if (n === 4) return tool('relay_lookup', { id: decision, revision: Number(v) })
  const entry = readLookup(input)
  assert.deepEqual(
    [entry.id, entry.kind, entry.revision, entry.truncated],
    [decision, 'decision', Number(v), false],
  )
  const quantity = Number(
    text(input, 'user')
      .join('\n')
      .match(/Print (\d+) labels/)[1],
  )
  const capacity = Number(entry.text.match(/Use (\d+) labels per sheet/)[1])
  const answer = JSON.stringify({ policy: entry.text, sheets: Math.ceil(quantity / capacity) })
  if (n === 5) return tool('relay_ack', { id: replyId, result: answer })
  if (n === 6) return answer
  throw Error('Unexpected inference request')
}

test('delayed answer outside recent brief through the isolated CLI', { timeout: 30000 }, async (t) => {
  const { c, root, requests } = await isolated(t, response)
  const starts = [],
    events = [],
    tools = []
  const send = c.send.bind(c)
  c.send = (packet) => {
    if (['turn/start', 'turn/steer'].includes(packet.method)) starts.push(packet.params)
    send(packet)
  }
  c.on('event', ({ method, params }) => {
    if (method === 'turn/started') events.push(params.threadId)
  })
  c.on('request', ({ method, params }) => {
    if (method === 'item/tool/call') tools.push(params)
  })
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(makeProject('Shipping', root, 'main'))
  const relay = new Coordinator(db, c)
  const p = relay.projects[0]
  const actions = []
  const act = (type, data) => {
    actions.push(type)
    return relay.action({ type, project: p.id, key: id(), ...data })
  }
  await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
  const ship = await act('worker', { name: 'Ship', role: 'Shipping' })
  const print = await act('worker', { name: 'Print', role: 'Printing' })
  const task = await act('task', { worker: ship, title: taskTitle })
  const work = p.tasks.find((t) => t.id === task)
  await until(
    () => p.issues.some((i) => i.peerQuestion) && p.workers.every((w) => !w.run),
    'Inbox escalation',
  )
  assert.equal(work.status, 'waiting')
  const issue = relay
    .snapshot()
    .projects.find((r) => r.id === p.id)
    .issues.find((i) => i.peerQuestion)
  assert.ok(issue.answerVersion)
  await act('pauseWorker', { worker: ship, paused: true, expectedRevision: 0 })
  const old = 'Use 8 labels per sheet.'
  await act('resolve', { id: issue.id, answer: old, expectedAnswerVersion: issue.answerVersion })
  const note = p.notes.find((n) => n.issue === issue.id)
  const reply = p.messages.find((m) => m.replyTo === issue.message)
  assert.equal(reply.resume, task)
  assert.equal(reply.text, old)
  const capacity = 17
  const current = 'Use ' + capacity + ' labels per sheet.'
  await act('note', { id: note.id, expectedRevision: 1, text: current })
  assert.equal(note.revision, 2)
  const newer = []
  for (let i = 0; i < 10; i++)
    newer.push(await act('note', { decision: true, text: 'Unrelated packing rule ' + i + '.' }))
  assert.equal(starts.length, 2)
  assert.equal(requests.length, 3)
  assert.equal(reply.state, 'sent')
  assert.equal(reply.attempt, undefined)
  await act('pauseWorker', { worker: ship, paused: false, expectedRevision: 1 })
  await until(() => work.status === 'completed' && p.workers.every((w) => !w.run), 'checked final result')
  assert.deepEqual(actions.slice(actions.indexOf('resolve') + 1), [...Array(11).fill('note'), 'pauseWorker'])
  assert.equal(requests.length, 6)
  const [saved] = db.load()
  assert.equal(saved.messages.length, 2)
  const received = saved.messages.find((m) => m.id === reply.id)
  const [done] = saved.tasks
  assert.equal(done.attempts.length, 2)
  const resume = done.attempts[1]
  assert.deepEqual([received.attempt, received.state, received.text], [resume.id, 'acted', old])
  assert.deepEqual(resume.brief.decisions.map((d) => d.id).sort(), newer.sort())
  const expected = [ship, print, ship].map((w) => p.workers.find((v) => v.id === w).codex)
  assert.deepEqual(events, expected)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    expected,
  )
  assert.equal(starts.at(-1).clientUserMessageId, resume.id)
  const first = requests[3].input
  const marker = activeMarker(first)
  assert.equal(marker.attempt, resume.id)
  const group = marker.groups.relayBrief ? 'relayBrief' : 'relayBody'
  const meta = marker.groups[group]
  const chunks = text(first, 'developer')
    .filter((s) => s.startsWith('<' + meta.id + 'p'))
    .slice(-meta.parts)
  const shared = providerGroup(chunks, group, meta)
  for (let i = 0; i < 10; i++) assert.ok(shared.includes('Unrelated packing rule ' + i + '.'))
  assert.ok(!JSON.stringify(first).includes(current))
  const notice = 'Historical answer. Decision ' + note.id + ' was revised to v2.'
  for (const { input } of requests.slice(3)) {
    assert.equal(activeMarker(input).attempt, resume.id)
    const m = user(input)
    assert.ok(m.includes('(ID ' + reply.id + ')'))
    assert.ok(m.includes(notice))
    assert.equal(m.split(old).length, 2)
  }
  assert.deepEqual(
    tools.map((q) => q.tool),
    ['relay_send', 'relay_lookup', 'relay_ack'],
  )
  assert.deepEqual(tools[1].arguments, { id: note.id, revision: 2 })
  assert.equal(tools[2].arguments.id, reply.id)
  assert.equal(readLookup(requests[4].input).text, current)
  assert.equal(
    db.history(p).filter((e) => e.kind === 'lookup' && e.lookupOwner.attempt === resume.id).length,
    1,
  )
  const checked = { policy: current, sheets: Math.ceil(109 / capacity) }
  assert.deepEqual(JSON.parse(done.result), checked)
  assert.deepEqual(JSON.parse(tools[2].arguments.result), checked)
  t.diagnostic(
    JSON.stringify({ turnStarts: events.length, providerRequests: requests.length, lookups: 1, checked }),
  )
})
