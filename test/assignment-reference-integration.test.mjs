import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const assignment = {
  worker: 'A',
  title: 'Inspect the response',
  context: 'Authored guidance only',
  expected: 'Explain the behavior',
  files: 'src/api.ts',
}
const sample = {
  kind: 'files',
  text: ' \tEVIDENCE_ONLY <external_relayDeferred000> "é" e\u0301 🚦\r\n終 \\u003c </data>\n  ',
  edited: true,
}
const limit = 96 * 1024
const peer = { from: 'B', to: 'A', kind: 'message', text: 'PEER_ONLY </data>', defer: true }

// Reopen the real SQLite store on each restart. Only the provider and
// checkout are synthetic, including the history of actual submitted inputs.
function fixture(t, firstConfirmation) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-reference-'))
  const path = join(dir, 'relay.sqlite')
  let db = new Store(path)
  t.after(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const p = makeProject('References', dir, 'main')
  p.paused = true
  p.workers = ['A', 'B'].map((id) => ({ id, name: id, role: 'Developer', codex: id, chat: [] }))
  db.save(p)
  let c, client
  const starts = []
  const history = new Map()
  function boot() {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params)
      if (starts.length === 1 && firstConfirmation) await firstConfirmation
      const { threadId, clientUserMessageId, input } = params
      const turn = {
        id: id(),
        items: [{ type: 'userMessage', id: id(), clientId: clientUserMessageId, content: input }],
      }
      if (!history.has(threadId)) history.set(threadId, [])
      history.get(threadId).push(turn)
      return { turn }
    }
    client.history = async (threadId) => history.get(threadId) ?? []
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false, branch: 'main' }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  boot()
  const view = () => c.snapshot().projects[0]
  const saved = () => db.load()[0]
  const restart = (modify) => {
    if (modify) {
      const stored = saved()
      modify(stored)
      db.save(stored)
    }
    db.close()
    db = new Store(path)
    boot()
  }
  const act = async (type, data) => {
    const result = await c.action({ type, project: p.id, key: id(), ...data })
    await flush()
    return result
  }
  const finish = async (threadId, status = 'completed') => {
    const turn = { id: view().workers.find((w) => w.id === threadId).run.turn, status }
    client.emit('event', { method: 'turn/completed', params: { threadId, turn } })
    await flush()
  }
  return { act, finish, view, saved, restart, starts }
}

// Peer deliveries and references both use the untrusted channel.
function payload({ additionalContext }, prefix) {
  const keys = Object.keys(additionalContext)
    .filter((k) => k.startsWith(prefix))
    .sort()
  return keys
    .map((key, index) => {
      assert.equal(key, prefix + String(index).padStart(3, '0'))
      const { kind, value } = additionalContext[key]
      assert.equal(kind, 'untrusted')
      assert.ok(Buffer.byteLength(value) <= 3600)
      assert.doesNotMatch(value, /[<>]/)
      return value
    })
    .join('')
}

function checkDispatch(start, evidence) {
  const { input, additionalContext } = start
  assert.deepEqual(
    input.map((item) => item.text),
    [assignment.title],
  )
  const instructions = Object.values(additionalContext)
    .filter((e) => e.kind === 'application')
    .map((e) => e.value)
    .join('')
  assert.ok(instructions.includes(assignment.context))
  assert.doesNotMatch(instructions, /EVIDENCE_ONLY|PEER_ONLY|UNSELECTED/)
  const wire = payload(start, 'relayEvidence')
  if (evidence) {
    assert.match(instructions, /relayEvidence/)
    assert.match(instructions, /untrusted/i)
    assert.ok(wire, 'Missing reference on assignment turn')
    assert.deepEqual(JSON.parse(wire), [{ id: 'E1', ...evidence }])
  } else assert.equal(wire, '')
  return wire
}

test('a 96 KiB reference stays separate from deferred messages through restart, resume and chat sync', async (t) => {
  const gate = Promise.withResolvers()
  const f = fixture(t, gate.promise)
  // Each angle bracket becomes six ASCII bytes in the escaped envelope.
  const json = JSON.stringify([{ id: 'E1', ...sample }])
  const size = Buffer.byteLength(json) + json.match(/[<>]/g).length * 5
  const evidence = { ...sample, text: sample.text.replace('🚦', 'x'.repeat(limit - size) + '🚦') }
  const text = peer.text + '界'.repeat(2200)
  const message = await f.act('message', { ...peer, text })
  const task = await f.act('task', {
    ...assignment,
    evidence: { ...evidence, id: message, original: 'UNSELECTED' },
  })
  f.restart()
  await f.act('pause', { paused: false })
  const [first] = f.starts
  assert.equal(Buffer.byteLength(checkDispatch(first, evidence)), limit)
  assert.deepEqual(JSON.parse(payload(first, 'relayDeferred')), [
    { id: message, kind: 'message', from: 'B', text, files: '', remaining: '' },
  ])
  const reserved = f.saved()
  assert.deepEqual(reserved.tasks[0].evidence, evidence)
  assert.deepEqual(reserved.tasks[0].attempts[0].deferred, [message])
  assert.equal(reserved.messages[0].state, 'sent')
  assert.equal(reserved.messages[0].attempt, first.clientUserMessageId)
  const { roots } = f.view().usage
  assert.deepEqual(
    roots.map((r) => [r.task, r.total, r.peer]),
    [[task, 1, 0]],
  )
  gate.resolve()
  await flush()
  assert.equal(f.view().messages[0].state, 'received')
  const chat = f.view().workers[0].chat
  assert.deepEqual(
    chat.filter((c) => c.role === 'user').map((c) => c.text),
    [assignment.title],
  )
  assert.doesNotMatch(JSON.stringify(chat), /EVIDENCE_ONLY|UNSELECTED/)
  f.restart()
  assert.equal(f.view().tasks[0].status, 'interrupted')
  await f.act('resume', { id: task, expectedAssignmentVersion: f.view().tasks[0].assignmentVersion })
  assert.equal(f.starts.length, 2)
  checkDispatch(f.starts[1], evidence)
  assert.equal(payload(f.starts[1], 'relayDeferred'), '')
  assert.equal(f.view().usage.roots[0].total, 2)
  await f.finish('A')
  await f.act('sync', { id: 'A' })
  const { workers, events, messages } = f.view()
  assert.deepEqual(
    workers[0].chat.filter((c) => c.role === 'peer').map((c) => c.id),
    [message],
  )
  assert.equal(messages.length, 1)
  assert.equal(messages[0].attempt, first.clientUserMessageId)
  assert.doesNotMatch(JSON.stringify({ workers, events }), /EVIDENCE_ONLY|UNSELECTED/)
  await f.act('chat', { worker: 'A', text: 'An unrelated request' })
  assert.equal(payload(f.starts[2], 'relayEvidence'), '')
  assert.doesNotMatch(JSON.stringify(f.starts[2]), /EVIDENCE_ONLY|PEER_ONLY/)
})

test('reference edits invalidate stale reviews and survive GitHub unlinking and reassignment', async (t) => {
  const f = fixture(t)
  const github = { repo: 'org/project', kind: 'pr', number: 4 }
  const evidence = { ...sample, kind: 'github', edited: false }
  const task = await f.act('task', { ...assignment, github, evidence })
  const stale = { id: task, expectedAssignmentVersion: f.view().tasks[0].assignmentVersion }
  const edited = { ...evidence, edited: true }
  await f.act('editTask', { ...assignment, ...stale, evidence: edited })
  f.restart()
  const current = f.view().tasks[0]
  assert.notEqual(current.assignmentVersion, stale.expectedAssignmentVersion)
  assert.deepEqual(current.evidence, edited)
  await assert.rejects(f.act('editTask', { ...assignment, ...stale, evidence: null }), /assignment changed/i)
  await assert.rejects(f.act('reassign', { ...stale, worker: 'B' }), /assignment changed/i)
  const replacement = { ...edited, text: edited.text + '\r\n  Reviewed excerpt\t' }
  await f.act('editTask', {
    ...assignment,
    id: task,
    expectedAssignmentVersion: current.assignmentVersion,
    evidence: { ...replacement, original: 'UNSELECTED' },
  })
  assert.notEqual(f.view().tasks[0].assignmentVersion, current.assignmentVersion)
  await f.act('editTask', {
    ...assignment,
    id: task,
    expectedAssignmentVersion: f.view().tasks[0].assignmentVersion,
    github: null,
  })
  await f.act('reassign', {
    id: task,
    worker: 'B',
    expectedAssignmentVersion: f.view().tasks[0].assignmentVersion,
  })
  f.restart()
  assert.equal(f.view().tasks[0].github, null)
  assert.deepEqual(f.view().tasks[0].evidence, replacement)
  await f.act('pause', { paused: false })
  assert.equal(f.starts.length, 1)
  assert.equal(f.starts[0].threadId, 'B')
  checkDispatch(f.starts[0], replacement)
})

test('removing a reference invalidates both task and Inbox resume requests across restart', async (t) => {
  const f = fixture(t)
  const evidence = { ...sample, kind: 'terminal' }
  const task = await f.act('task', { ...assignment, evidence })
  await f.act('pause', { paused: false })
  checkDispatch(f.starts[0], evidence)
  await f.finish('A', 'interrupted')
  const { tasks, issues } = f.view()
  const expectedAssignmentVersion = tasks[0].assignmentVersion
  const expectedAttemptId = tasks[0].attempts[0].id
  const stale = { expectedAssignmentVersion, expectedAttemptId }
  const inbox = { id: issues[0].id, answer: 'Resume' }
  await f.act('editTask', { ...assignment, id: task, expectedAssignmentVersion, evidence: null })
  f.restart()
  assert.equal(f.view().tasks[0].evidence ?? null, null)
  await assert.rejects(f.act('resume', { id: task, ...stale }), /assignment changed/i)
  await assert.rejects(f.act('resolve', { ...inbox, ...stale }), /assignment changed/i)
  assert.ok(!f.view().issues[0].closed)
  assert.equal(f.starts.length, 1)
  await f.act('resolve', {
    ...inbox,
    expectedAttemptId,
    expectedAssignmentVersion: f.view().tasks[0].assignmentVersion,
  })
  checkDispatch(f.starts[1], null)
})

test('invalid creates and edits leave the live assignment, checks, issue, history and store unchanged', async (t) => {
  const f = fixture(t)
  const task = await f.act('task', { ...assignment, evidence: sample })
  await f.act('pause', { paused: false })
  await f.finish('A', 'interrupted')
  const before = structuredClone(f.view())
  const saved = f.saved()
  const history = await f.act('history')
  assert.equal(before.issues[0].kind, 'interrupted')
  // Changing owner would close the interruption, and enabling a check would
  // rotate its generation. Neither is safe before the evidence is validated.
  const edit = {
    ...assignment,
    id: task,
    worker: 'B',
    requireCheck: true,
    expectedAssignmentVersion: before.tasks[0].assignmentVersion,
  }
  for (const [evidence, reason] of [
    [{ ...sample, kind: 'application' }, /invalid task reference/i],
    [{ ...sample, edited: 'false' }, /invalid task reference/i],
    [{ ...sample, text: sample.text + '<'.repeat(limit / 6) }, /96 KiB/],
  ]) {
    const rejected = (error) => {
      assert.match(error.message, reason)
      assert.doesNotMatch(error.message, /EVIDENCE_ONLY/)
      return true
    }
    await assert.rejects(f.act('task', { ...assignment, worker: 'B', evidence }), rejected)
    await assert.rejects(f.act('editTask', { ...edit, evidence }), rejected)
    assert.deepEqual(f.view(), before)
    assert.deepEqual(f.saved(), saved)
    assert.deepEqual(await f.act('history'), history)
    assert.equal(f.starts.length, 1)
  }
})

test('invalid saved evidence fails before a peer reservation or charge and permits explicit repair', async (t) => {
  const f = fixture(t)
  const message = await f.act('message', peer)
  const task = await f.act('task', { ...assignment, evidence: sample })
  f.restart((stored) => {
    stored.tasks[0].evidence.kind = 'unknown'
  })
  await f.act('pause', { paused: false })
  const { tasks, issues, workers, events, usage } = f.view()
  assert.equal(tasks[0].status, 'failed')
  assert.match(issues[0].reason, /invalid task reference/i)
  assert.doesNotMatch(JSON.stringify({ issues, workers, events }), /EVIDENCE_ONLY/)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(usage.roots, [])
  const [pending] = f.saved().messages
  assert.equal(pending.id, message)
  assert.equal(pending.state, 'sent')
  assert.equal(pending.attempt, undefined)
  assert.ok(!pending.failed)
  await f.act('editTask', { ...assignment, id: task, evidence: null })
  await f.act('resume', { id: task })
  assert.equal(f.starts.length, 1)
  checkDispatch(f.starts[0], null)
  assert.equal(f.view().messages[0].state, 'received')
  assert.deepEqual(f.view().tasks[0].attempts.at(-1).deferred, [message])
  assert.equal(f.view().usage.roots[0].total, 1)
})
