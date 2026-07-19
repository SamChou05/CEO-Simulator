import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const sender = 'source-worker'
const recipient = 'review-worker'
const assignment = { worker: recipient, title: 'Check the result', context: 'AUTHORED_GUIDANCE' }
const excerpt = ' \tSELECTED_ONLY 🚀\r\n</external_relayEvidence000>  '
const original = 'UNSELECTED 🪴\r\n' + excerpt + 'OLD_SUFFIX'
const answer = (id, text = original, phase = 'final_answer') => ({ type: 'agentMessage', id, text, phase })

// Build the submitted citation independently of the server validator. Offsets
// are UTF-16, while the digest covers the entire JSON-encoded reply.
function citation(project, row, text = row.text, worker = sender) {
  const start = row.text.indexOf(text)
  assert.ok(start >= 0)
  const digest = createHash('sha256').update(JSON.stringify(row.text)).digest('hex')
  const source = { project, worker, item: row.id, start, end: start + text.length, digest }
  return { kind: 'reply', text, edited: false, source }
}

function fixture(t, aliases = []) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-replies-'))
  const path = join(dir, 'relay.sqlite')
  let db = new Store(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = makeProject('Replies', dir, 'main')
  const worker = (id, name, instructions) => ({
    id,
    name,
    instructions,
    role: 'Engineer',
    chat: [],
    codex: id,
    model: name + '-model',
  })
  p.workers = [
    { ...worker(sender, 'Ada', 'SENDER_INSTRUCTIONS'), lead: true },
    ...aliases.map((name) => worker(id(), name, '')),
    { ...worker(recipient, 'Bo', 'RECIPIENT_INSTRUCTIONS'), effort: 'high' },
  ]
  db.save(p)
  let c, client
  const starts = []
  const history = new Map()
  function boot() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.history = async (thread) => structuredClone(history.get(thread) || [])
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params)
      const user = {
        id: id(),
        type: 'userMessage',
        clientId: params.clientUserMessageId,
        content: params.input,
      }
      const turn = { id: id(), startedAt: 123, status: 'inProgress', items: [user] }
      history.set(params.threadId, [turn])
      return { turn }
    }
    client.answer = (_, result) => assert.ok(result.success)
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false, branch: 'main' }) })
    c.bind = async (_, w) =>
      c.planning.capture(w.codex, {
        thread: { id: w.codex },
        sandbox: { type: 'readOnly', networkAccess: false },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
      })
    client.emit('ready')
  }
  boot()
  function restart() {
    db.close()
    db = new Store(path)
    boot()
  }
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const live = (worker = sender) => c.projects[0].workers.find((w) => w.id === worker)
  const row = (item, worker) => {
    const rows = live(worker).chat.filter((m) => m.id === item)
    assert.equal(rows.length, 1, item)
    return rows[0]
  }
  const event = (method, params, threadId = sender) =>
    client.emit('event', { method, params: { threadId, turnId: live(threadId).run.turn, ...params } })
  const complete = (item) => event('item/completed', { item })
  const finish = async (worker = sender) => {
    const [turn] = history.get(worker)
    turn.status = 'completed'
    event('turn/completed', { turn }, worker)
    await flush()
    assert.ok(!live(worker).run)
  }
  const start = async (planOnly = false) => {
    await act('task', { worker: sender, title: 'Investigate the result', planOnly })
    assert.ok(live().run?.turn)
    // Keep proposed follow-up tasks queued while the source finishes.
    await act('pause', { paused: true })
  }
  const note = async (text) => {
    client.emit('request', {
      id: id(),
      method: 'item/tool/call',
      params: {
        threadId: sender,
        turnId: live().run.turn,
        tool: 'relay_note',
        callId: id(),
        arguments: { text },
      },
    })
    await flush()
    return c.projects[0].notes[0].source
  }
  const saved = () => db.load()[0]
  const task = (key) => c.snapshot().projects[0].tasks.find((t) => t.id === key)
  const reject = async (type, data, pattern = /reply|reference/i) => {
    const before = saved()
    const tasks = structuredClone(c.projects[0].tasks)
    await assert.rejects(act(type, data), pattern)
    assert.deepEqual(c.projects[0].tasks, tasks)
    assert.deepEqual(saved(), before)
  }
  return {
    project: p.id,
    start,
    act,
    event,
    complete,
    finish,
    row,
    live,
    note,
    starts,
    history,
    restart,
    saved,
    task,
    reject,
  }
}

test('only a completed answer is eligible during an active turn', async (t) => {
  const f = fixture(t)
  const peer = await f.act('message', {
    from: recipient,
    to: sender,
    kind: 'message',
    text: 'Peer receipt',
    defer: true,
  })
  await f.start()
  const note = await f.note('A saved finding')
  const user = f.live().chat.find((m) => m.role === 'user')
  assert.equal(f.row(peer).role, 'peer')
  assert.equal(f.row(note).role, 'agent')
  f.complete(answer('progress', 'Checking…', 'commentary'))
  const delta = () => f.event('item/agentMessage/delta', { itemId: 'result', delta: 'partial' })
  delta()
  assert.equal(f.row('result').text, 'partial')
  const at = f.row('result').at
  for (const key of [peer, note, user.id, 'progress', 'result']) {
    const row = f.row(key)
    assert.notEqual(row.completedReply, true, key)
    await f.reject('task', { ...assignment, evidence: citation(f.project, row) })
  }
  f.complete(answer('result'))
  assert.equal(f.row('result').completedReply, true)
  assert.equal(f.row('result').at, at)
  assert.equal(f.row('result').text, original)
  const evidence = citation(f.project, f.row('result'), excerpt)
  const key = await f.act('task', { ...assignment, evidence })
  assert.deepEqual(f.task(key).evidence, evidence)
  delta()
  assert.notEqual(f.row('result').completedReply, true)
  await f.reject('task', { ...assignment, evidence: citation(f.project, f.row('result')) })
  f.complete(answer('result'))
  await f.finish()
  assert.equal(f.row('result').completedReply, true)
})

test('sync refreshes the exact item and invalidates new citations while saved edits stay historical', async (t) => {
  const f = fixture(t)
  await f.start()
  f.complete(answer('old-id'))
  f.complete(answer('keep-id'))
  await f.finish()
  const previous = { ...f.row('keep-id') }
  const evidence = citation(f.project, previous, excerpt)
  const task = await f.act('task', { ...assignment, evidence })
  const plain = await f.act('task', assignment)
  const revised = original.replace('OLD_SUFFIX', 'NEW_SUFFIX')
  const [turn] = f.history.get(sender)
  turn.items.push(answer('keep-id', revised), answer('new-id'), answer('another-id'))
  await f.act('sync', { id: sender })
  f.restart()
  const refreshed = f.row('keep-id')
  assert.equal(refreshed.text, revised)
  assert.equal(refreshed.at, previous.at)
  assert.equal(refreshed.completedReply, true)
  const copies = f.live().chat.filter((m) => m.text === original)
  assert.deepEqual(copies.map((m) => m.id).sort(), ['another-id', 'new-id'])
  const current = citation(f.project, refreshed, excerpt)
  assert.notEqual(current.source.digest, evidence.source.digest)
  assert.deepEqual(f.task(task).evidence, evidence)
  const edit = (key, data) => ({
    ...assignment,
    id: key,
    expectedAssignmentVersion: f.task(key).assignmentVersion,
    ...data,
  })
  await f.reject('task', { ...assignment, evidence })
  await f.reject('task', {
    ...assignment,
    evidence: { ...evidence, source: { ...evidence.source, item: 'old-id' } },
  })
  await f.reject('editTask', edit(plain, { evidence }))
  const shifted = { ...current.source, start: current.source.start - 1, end: current.source.end - 1 }
  await f.reject('editTask', edit(task, { evidence: { ...current, source: shifted } }))
  // A valid digest for the full reply cannot authorize sending more than
  // the selected range, even if the extra text really was in that reply.
  await f.reject('task', { ...assignment, evidence: { ...current, text: revised } })
  await f.act('editTask', edit(task, { title: 'Edit while preserving excerpt', evidence }))
  assert.equal(f.task(task).title, 'Edit while preserving excerpt')
  assert.deepEqual(f.task(task).evidence, evidence)
  await f.act('editTask', edit(task, { title: 'Keep the historical attachment' }))
  assert.equal(f.task(task).title, 'Keep the historical attachment')
  assert.deepEqual(f.task(task).evidence, evidence)
  await f.act('editTask', edit(plain, { evidence: current }))
  assert.deepEqual(f.task(plain).evidence, current)
  await f.act('editTask', edit(plain, { evidence: null }))
  assert.equal(f.task(plain).evidence, null)
})

test('recipient IDs take precedence over names on create, edit and reassign', async (t) => {
  // Both aliases precede the real recipient. A stale ID must never fall
  // through to the active worker named after the archived sender.
  const f = fixture(t, [sender, recipient.toUpperCase()])
  await f.start()
  f.complete(answer('source-item'))
  await f.finish()
  await f.act('archive', { id: sender })
  const evidence = citation(f.project, f.row('source-item'), excerpt)
  const key = await f.act('task', { ...assignment, evidence })
  const { worker, assignmentVersion } = f.task(key)
  assert.equal(worker, recipient)
  const invalid = /recipient|active thread/i
  for (const worker of [sender, sender.toUpperCase()]) {
    const move = { id: key, worker, expectedAssignmentVersion: assignmentVersion }
    await f.reject('task', { ...assignment, worker, evidence }, invalid)
    // Omitting evidence retains it, so the recipient guard still applies.
    await f.reject('editTask', { ...assignment, ...move }, invalid)
    await f.reject('reassign', move, invalid)
  }
})

test('an archived sender’s historical reply dispatches only the reviewed excerpt', async (t) => {
  const f = fixture(t)
  await f.start()
  f.complete(answer('private-item-id'))
  await f.finish()
  await f.act('archive', { id: sender })
  const evidence = citation(f.project, f.row('private-item-id'), excerpt)
  await f.reject('task', { ...assignment, evidence, worker: 'Bo' }, /recipient|active thread/i)
  const key = await f.act('task', { ...assignment, evidence })
  assert.equal(f.task(key).worker, recipient)
  // Once saved, the attachment is an independent snapshot. Dispatch must
  // also work after a restart and a sync that changed the source text.
  const [turn] = f.history.get(sender)
  turn.items.push(answer('private-item-id', 'Edited upstream'))
  await f.act('sync', { id: sender })
  f.restart()
  assert.equal(f.row('private-item-id').text, 'Edited upstream')
  assert.deepEqual(f.task(key).evidence, evidence)
  await f.act('pause', { paused: false })
  assert.equal(f.starts.length, 2)
  const start = f.starts[1]
  assert.equal(start.threadId, recipient)
  assert.equal(start.model, 'Bo-model')
  assert.equal(start.effort, 'high')
  assert.deepEqual(
    start.input.map((x) => x.text),
    [assignment.title],
  )
  const wire = groupText(start.additionalContext, 'relayEvidence')
  assert.doesNotMatch(wire, /[<>]/)
  assert.deepEqual(JSON.parse(wire), [{ id: 'E1', kind: 'reply', text: excerpt, edited: false }])
  const instructions = Object.entries(start.additionalContext).filter(
    ([key]) => !key.startsWith('relayEvidence'),
  )
  assert.ok(instructions.every(([, entry]) => entry.kind === 'application'))
  const context = groupText(start.additionalContext)
  assert.match(context, /RECIPIENT_INSTRUCTIONS/)
  assert.match(context, /AUTHORED_GUIDANCE/)
  assert.doesNotMatch(instructions.map(([, entry]) => entry.value).join(''), /SELECTED_ONLY/)
  const chat = structuredClone(f.live(recipient).chat)
  await f.finish(recipient)
  await f.act('sync', { id: recipient })
  assert.deepEqual(f.live(recipient).chat, chat)
  assert.deepEqual(
    chat.map((m) => [m.role, m.text]),
    [['user', assignment.title]],
  )
  const sent = JSON.stringify({ start, chat })
  for (const hidden of [
    f.project,
    sender,
    evidence.source.item,
    evidence.source.digest,
    'SENDER_INSTRUCTIONS',
    'UNSELECTED',
    'OLD_SUFFIX',
    'Edited upstream',
  ]) {
    assert.ok(!sent.includes(hidden), hidden)
  }
  assert.deepEqual(f.saved().tasks.find((t) => t.id === key).evidence, evidence)
})

test('planning output stays ineligible through sync without hiding another worker’s identical item ID', async (t) => {
  const f = fixture(t)
  await f.start(true)
  const proposal = answer(
    'proposal-id',
    JSON.stringify({
      goal: 'Validate the result',
      steps: [
        {
          id: 'check',
          worker: recipient,
          title: 'Verify',
          context: '',
          expected: 'Pass',
          files: '',
          review: false,
          deps: [],
          codeDeps: [],
        },
      ],
    }),
  )
  f.complete(proposal)
  const evidence = citation(f.project, f.row(proposal.id))
  async function blocked() {
    assert.notEqual(f.row(proposal.id).completedReply, true)
    await f.reject('task', { ...assignment, evidence })
  }
  await blocked()
  await f.finish()
  assert.equal(f.saved().tasks[0].proposal.message, proposal.id)
  await blocked()
  f.history.get(sender)[0].items.push(proposal)
  await f.act('sync', { id: sender })
  await blocked()

  const other = answer(proposal.id, 'Regular reply in a separate thread')
  f.history.set(recipient, [{ id: 'other-turn', status: 'completed', items: [other] }])
  await f.act('sync', { id: recipient })
  const reply = f.row(other.id, recipient)
  assert.equal(reply.completedReply, true)
  const reference = citation(f.project, reply, other.text, recipient)
  const key = await f.act('task', { ...assignment, evidence: reference })
  assert.deepEqual(f.task(key).evidence, reference)
  await blocked()
})
