import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

const decision = {
  tool: 'relay_decide',
  arguments: { question: 'Which version?', reason: 'Define the contract', recommendation: 'Use v2' },
}
const answer = 'Use v3 for this release'
const finding = { tool: 'relay_note', arguments: { text: 'The client accepts v3 in api.ts' } }
const send = { tool: 'relay_send', arguments: { to: 'Peer', kind: 'message', text: 'Use v3', defer: true } }
const delegate = {
  tool: 'relay_delegate',
  arguments: { to: 'Peer', goal: 'Check v3', context: 'API', expected: 'Report compatibility' },
}

async function fixture(t, review = false, extra = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Retry', '/fixture', 'main')
  p.workers = ['Lead', 'Peer'].map((name) => ({
    name,
    id: name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  db.save(p)
  const packets = []
  const starts = []
  let client, c
  const boot = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    client.send = (packet) => packets.push(packet)
    client.answer = (id, result) => packets.push({ id, result })
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  boot()
  const act = async (type, params) => {
    const result = await c.action({ type, project: p.id, key: id(), ...params })
    await flush()
    return result
  }
  const task = await act('task', { worker: 'Lead', title: 'Design API', review, ...extra })
  const view = () => c.snapshot().projects[0]
  const turn = () => view().workers[0].run.turn
  const open = () => view().issues.filter((i) => !i.closed)
  const fire = (request, spec = decision, callId = 'op', turnId = turn()) =>
    client.emit('request', {
      method: 'item/tool/call',
      id: request,
      params: { threadId: 'Lead', turnId, callId, ...spec },
    })
  const resolved = (requestId, turnId) =>
    client.emit('event', {
      method: 'serverRequest/resolved',
      params: { threadId: 'Lead', turnId, requestId },
    })
  const reply = (issue) => act('resolve', { id: issue.id, answer })
  const packet = (request) => {
    const replies = packets.filter((p) => p.id === request)
    assert.equal(replies.length, 1, 'one response for ' + typeof request + ' ' + request)
    return replies[0]
  }
  const success = (request) => {
    const { result } = packet(request)
    assert.equal(result?.success, true)
    return result
  }
  const rejected = (request) => {
    const result = packet(request)
    assert.ok(result.error || result.result?.success === false, 'reject conflicting or stale call')
    assert.ok(!JSON.stringify(result).includes(answer), 'do not leak a prior answer')
  }
  const restart = async () => {
    client.online = false
    client.emit('offline', 'Disconnected')
    boot()
    await act('resume', { id: task })
  }
  const finish = async () => {
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: 'Lead', turn: { id: turn(), status: 'completed' } },
    })
    await flush()
  }
  return {
    db,
    act,
    task,
    packets,
    starts,
    view,
    turn,
    open,
    fire,
    resolved,
    reply,
    success,
    rejected,
    restart,
    finish,
    get client() {
      return client
    },
  }
}

const handoff = {
  tool: 'relay_decide',
  arguments: {
    question: 'Claude Code handoff',
    reason: 'Review API compatibility.',
    recommendation: 'Review or skip.',
  },
}

test('skip resumes the waiting turn once and only replays to the original call', async (t) => {
  const f = await fixture(t, false, { claudeHandoff: true })
  f.fire('first', handoff)
  const [issue] = f.open()
  assert.ok(issue.claudeHandoff)
  const skip = () =>
    f.act('resolve', {
      id: issue.id,
      expectedAnswerVersion: issue.answerVersion,
      claudeReply: 'skip',
      answer: 'Skip',
    })
  await skip()
  await assert.rejects(skip())
  assert.match(f.success('first').contentItems[0].text, /skipped Claude Code/)
  f.fire('retry', handoff)
  assert.deepEqual(f.success('retry'), f.success('first'))
  f.fire('another', handoff, 'new-call')
  f.rejected('another')
  assert.equal(f.view().tasks[0].status, 'working')
  assert.deepEqual(f.open(), [])
  assert.deepEqual(f.view().notes, [])
  assert.deepEqual(f.starts, ['Lead'])
})

test('retiring the waiting request prevents a late Claude report', async (t) => {
  const f = await fixture(t, false, { claudeHandoff: true })
  f.fire('waiting', handoff)
  const [issue] = f.open()
  assert.ok(issue.claudeHandoff)
  f.resolved('waiting', f.turn())
  await assert.rejects(
    f.act('resolve', {
      id: issue.id,
      expectedAnswerVersion: issue.answerVersion,
      claudeReply: 'report',
      answer,
    }),
  )
  assert.deepEqual(f.open(), [])
  assert.deepEqual(f.packets, [])
  assert.deepEqual(f.view().notes, [])
})

test('two live RPC IDs share one decision, one note and one exact answer', async (t) => {
  const f = await fixture(t)
  f.fire(0)
  f.fire(0)
  f.fire('0', {
    tool: decision.tool,
    arguments: { recommendation: 'Use v2', reason: 'Define the contract', question: 'Which version?' },
  })
  await flush()
  assert.deepEqual(f.packets, [])
  assert.equal(f.open().length, 1)
  const [issue] = f.open()
  await f.reply(issue)
  assert.deepEqual(f.success(0), f.success('0'))
  assert.equal(JSON.parse(f.success(0).contentItems[0].text), answer)
  assert.equal(f.view().notes.length, 1)
  assert.equal(f.view().notes[0].issue, issue.id)
  assert.equal(f.view().tasks[0].status, 'working')
  assert.deepEqual(f.starts, ['Lead'])
})

for (const retired of [0, '0'])
  test('Codex can retire only the ' + typeof retired + ' RPC alias', async (t) => {
    const f = await fixture(t)
    f.fire(0)
    f.fire('0')
    const [issue] = f.open()
    assert.equal(f.open().length, 1)
    f.resolved(retired)
    f.resolved(retired)
    assert.deepEqual(
      f.open().map((i) => i.id),
      [issue.id],
    )
    assert.equal(f.view().tasks[0].status, 'blocked')
    await f.reply(issue)
    assert.equal(f.packets.length, 1)
    f.success(retired === 0 ? '0' : 0)
    assert.equal(f.view().notes.length, 1)
  })

test('retiring all aliases closes the issue without granting a decision', async (t) => {
  const f = await fixture(t)
  f.fire(1)
  f.fire(2)
  const [issue] = f.open()
  f.resolved(2)
  f.resolved(1)
  assert.equal(f.view().issues.length, 1)
  assert.deepEqual(f.open(), [])
  assert.equal(f.view().tasks[0].status, 'working')
  await assert.rejects(f.reply(issue))
  assert.deepEqual(f.packets, [])
  assert.deepEqual(f.view().notes, [])
})

test('conflicting recommendations cannot receive a pending or previously accepted answer', async (t) => {
  const f = await fixture(t)
  const conflict = {
    ...decision,
    arguments: { ...decision.arguments, recommendation: 'Publish immediately' },
  }
  f.fire(1)
  f.fire(2, conflict)
  await flush()
  f.rejected(2)
  assert.equal(f.open().length, 1)
  await f.reply(f.open()[0])
  f.fire(3, conflict)
  f.fire(4)
  await flush()
  f.rejected(3)
  assert.deepEqual(f.success(4), f.success(1))
  assert.deepEqual(f.open(), [])
  assert.equal(f.view().notes.length, 1)
})

for (const spec of [send, finding, delegate]) {
  test(spec.tool + ' cannot reuse a pending or accepted decision ID', async (t) => {
    const f = await fixture(t)
    f.fire(1)
    f.fire(2, spec)
    await flush()
    f.rejected(2)
    await f.reply(f.open()[0])
    f.fire(3, spec)
    await flush()
    f.rejected(3)
    assert.equal(f.view().notes.length, 1)
    assert.equal(f.view().tasks.length, 1)
    assert.deepEqual(f.view().messages, [])
    assert.deepEqual(f.starts, ['Lead'])
  })

  test('a decision cannot reuse a committed ' + spec.tool + ' receipt', async (t) => {
    const f = await fixture(t)
    f.fire(1, spec)
    await flush()
    f.success(1)
    f.fire(2)
    await flush()
    f.rejected(2)
    assert.deepEqual(f.open(), [])
  })
}

test('disconnect expires both RPC aliases and stale turn events cannot settle their replacements', async (t) => {
  const f = await fixture(t)
  const old = f.turn()
  f.fire(1)
  f.fire(2)
  const [expired] = f.open()
  await f.restart()
  f.fire(3, decision, 'op', old)
  f.rejected(3)
  f.fire(1)
  f.fire(2)
  f.resolved(1, old)
  await assert.rejects(f.reply(expired))
  const [current] = f.open()
  assert.equal(f.open().length, 1)
  assert.notEqual(current.id, expired.id)
  await f.reply(current)
  assert.deepEqual(f.success(1), f.success(2))
  assert.equal(f.view().notes.length, 1)
  assert.equal(f.view().issues.filter((i) => i.kind === 'question').length, 2)
})

test('a durable answer can replay on explicit Resume but cannot transfer to a different assignment', async (t) => {
  const f = await fixture(t)
  f.fire(1)
  await f.reply(f.open()[0])
  await f.restart()
  f.fire(2)
  await flush()
  assert.deepEqual(f.success(2), f.success(1))
  assert.deepEqual(f.open(), [])
  await f.finish()
  await f.act('task', { worker: 'Lead', title: 'Unrelated work' })
  f.fire(3)
  await flush()
  f.rejected(3)
  assert.equal(f.view().notes.length, 1)
  assert.deepEqual(f.open(), [])
})

test('review feedback separates decision receipts while unchanged Resume still replays', async (t) => {
  const f = await fixture(t, true)
  f.fire(1)
  await f.reply(f.open()[0])
  const original = f.turn()
  const revise = async () => {
    await f.finish()
    const [review] = f.open()
    assert.equal(review.kind, 'review')
    await f.act('resolve', { id: review.id, revise: true, answer: 'Switch this release to v4.' })
  }
  await revise()
  f.fire(2, decision, 'op', original)
  f.rejected(2)
  f.fire(3)
  f.rejected(3)
  assert.deepEqual(f.open(), [])

  f.fire(4, decision, 'revised')
  await f.act('resolve', { id: f.open()[0].id, answer: 'Use v4' })
  assert.equal(JSON.parse(f.success(4).contentItems[0].text), 'Use v4')
  await f.restart()
  f.fire(5)
  f.rejected(5)
  f.fire(6, decision, 'revised')
  assert.deepEqual(f.success(6), f.success(4))

  // Repeating the same feedback still starts a distinct revision.
  await revise()
  f.fire(7, decision, 'revised')
  f.rejected(7)
  assert.deepEqual(f.open(), [])
  assert.equal(f.view().notes.length, 2)
})

for (const action of ['note', 'deleteNote'])
  test('a decision invalidated by ' + action + ' cannot grant an old answer on retry', async (t) => {
    const f = await fixture(t)
    f.fire(1)
    await f.reply(f.open()[0])
    const [note] = f.view().notes
    await f.act(action, { id: note.id, text: 'Revised decision', expectedRevision: 1 })
    await f.restart()
    f.fire(2)
    await flush()
    f.rejected(2)
    assert.equal(f.view().notes.length, 1)
    assert.deepEqual(f.open(), [])
  })

test('a committed note is not duplicated after restart or replaced by a conflicting payload', async (t) => {
  const f = await fixture(t)
  f.fire(1, finding)
  await flush()
  const original = f.success(1)
  await f.restart()
  f.fire(2, finding)
  f.fire(3, { ...finding, arguments: { text: 'Contradictory finding' } })
  await flush()
  assert.deepEqual(f.success(2), original)
  f.rejected(3)
  assert.deepEqual(
    f.view().notes.map((n) => n.text),
    [finding.arguments.text],
  )
})

test('a reused RPC ID cannot turn a prior decision into command approval', async (t) => {
  const f = await fixture(t)
  f.fire(1)
  f.fire(2)
  await f.reply(f.open()[0])
  const original = f.success(1)
  f.packets.length = 0
  f.client.emit('request', {
    id: 1,
    method: 'item/commandExecution/requestApproval',
    params: { threadId: 'Lead', turnId: f.turn(), command: 'Example command' },
  })
  await flush()
  assert.deepEqual(f.packets, [])
  const [approval] = f.open()
  assert.equal(approval.kind, 'permission')
  f.fire(3)
  await flush()
  assert.deepEqual(f.success(3), original)
  assert.deepEqual(
    f.open().map((i) => i.id),
    [approval.id],
  )
  assert.equal(f.view().tasks[0].status, 'blocked')
  await f.act('resolve', { id: approval.id, answer: 'Decline' })
  assert.deepEqual(
    f.packets.filter((p) => p.id === 1),
    [{ id: 1, result: { decision: 'decline' } }],
  )
})

for (const [first, other] of [
  [finding, send],
  [send, finding],
  [delegate, finding],
  [finding, delegate],
  [delegate, send],
  [send, delegate],
])
  test(first.tool + ' and ' + other.tool + ' cannot share an operation ID', async (t) => {
    const f = await fixture(t)
    f.fire(1, first)
    await flush()
    f.success(1)
    const before = structuredClone(f.view())
    f.fire(2, other)
    await flush()
    f.rejected(2)
    assert.deepEqual(f.view().notes, before.notes)
    assert.deepEqual(f.view().tasks, before.tasks)
    assert.deepEqual(f.view().messages, before.messages)
  })
test('pipe closed after committing a note', async (t) => {
  const f = await fixture(t)
  f.client.answer = () => {
    throw new Error('Codex is offline')
  }
  f.fire(1, finding)
  await flush()
  await f.restart()
  f.fire(2, finding)
  await flush()
  f.success(2)
  assert.equal(f.view().notes.length, 1)
})

test('a lost duplicate answer leaves exactly one durable decision and no new prompt', async (t) => {
  const f = await fixture(t)
  const send = f.client.answer
  f.client.answer = (request, result) => {
    if (request === 2) throw new Error('Codex is offline')
    send(request, result)
  }
  f.fire(1)
  f.fire(2)
  await f.reply(f.open()[0])
  const original = f.success(1)
  await f.restart()
  f.fire(3)
  await flush()
  assert.deepEqual(f.success(3), original)
  assert.equal(f.open().length, 0)
  assert.equal(f.view().notes.length, 1)
})

test('an agent-created finding keeps verifiable chat provenance through exact retries', async (t) => {
  const f = await fixture(t)
  f.fire(1, finding)
  f.fire(2, finding)
  await flush()
  assert.deepEqual(f.success(1), f.success(2))
  const p = f.view()
  const [note] = p.notes
  const source = p.workers[0].chat.find((m) => m.id === note.source)
  assert.equal(note.sourceRole, source.role)
  assert.equal(note.sourceAt, source.at)
  assert.equal(note.sourceDigest, createHash('sha256').update(JSON.stringify(source.text)).digest('hex'))
  assert.equal(p.notes.length, 1)
  await f.act('note', { id: note.id, text: 'Use v4', expectedRevision: 1 })
  f.fire(3, finding)
  await flush()
  f.rejected(3)
  assert.equal(f.view().notes[0].text, 'Use v4')
})

for (const target of ['history', 'projects']) {
  test(
    'a rejected finding ' + target + ' write leaves no chat source or successful receipt on replay',
    async (t) => {
      const f = await fixture(t)
      const before = structuredClone(f.view().workers[0].chat)
      f.db.db.exec(
        'CREATE TEMP TRIGGER reject_note BEFORE INSERT ON ' +
          target +
          " BEGIN SELECT RAISE(ABORT,'note unavailable'); END",
      )
      for (const request of [1, 2]) {
        f.fire(request, finding)
        await flush()
        f.rejected(request)
        assert.deepEqual(f.view().notes, [])
        assert.deepEqual(f.view().workers[0].chat, before)
        assert.deepEqual(f.db.load()[0].notes, [])
      }
      f.db.db.exec('DROP TRIGGER reject_note')
      f.fire(3, finding)
      await flush()
      const accepted = f.success(3)
      const saved = f.db.load()[0]
      assert.equal(saved.notes.length, 1)
      const source = saved.notes[0].source
      assert.deepEqual(
        saved.workers[0].chat.filter((row) => row.id === source).map((row) => row.text),
        [finding.arguments.text],
      )
      await f.restart()
      f.fire(4, finding)
      await flush()
      assert.deepEqual(f.success(4), accepted)
      assert.deepEqual(
        f.view().notes.map((row) => row.id),
        [saved.notes[0].id],
      )
      assert.equal(
        f.db.history(saved).filter((e) => e.kind === 'note' && e.ref === saved.notes[0].id).length,
        1,
      )
    },
  )
}
