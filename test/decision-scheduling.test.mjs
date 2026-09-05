import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const pin = (id, revision = 1) => ({ id, revision })
const context = (start) =>
  Object.values(start.additionalContext)
    .map((entry) => entry.value)
    .join('')

// Reopen the database and replace the transport on restart. Keep the complete
// turn log across sessions to catch duplicate dispatches even after recovery.
function fixture(t) {
  const cwd = temporaryRepository(t)
  const file = join(cwd, 'workspace.sqlite')
  let store = new Store(file)
  t.after(() => store.close())
  const initial = makeProject('Decisions', cwd, 'main')
  initial.workers = ['A', 'B'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
  store.save(initial)
  const starts = []
  const answers = []
  let c, p, gate
  function pauseAt(phase) {
    const barrier = Promise.withResolvers()
    gate = { phase, barrier, reached: false }
    return { release: barrier.resolve, reached: () => gate.reached }
  }
  async function checkpoint(phase) {
    if (gate?.phase === phase) {
      gate.reached = true
      await gate.barrier.promise
    }
  }
  function connect() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.answer = (key, result) => answers.push({ key, result })
    client.rpc = async (method, args) => {
      if (method === 'thread/start' || method === 'thread/resume') {
        await checkpoint('bind')
        return { thread: { id: args.threadId || id() } }
      }
      if (method === 'turn/start') {
        starts.push(args)
        return { turn: { id: id() } }
      }
      assert.equal(method, 'thread/name/set')
      return {}
    }
    c = new Coordinator(store, client, undefined, {
      async observeCheckout() {
        await checkpoint('observe')
        return { branch: 'main', dirty: false }
      },
    })
    p = c.projects[0]
    client.emit('ready')
  }
  connect()
  const restart = async () => {
    store.close()
    store = new Store(file)
    connect()
    await flush()
  }
  const worker = (name) => p.workers.find((w) => w.id === name)
  const act = async (type, args = {}) => {
    const result = await c.action({ type, project: p.id, key: id(), ...args })
    await flush()
    return result
  }
  const finish = async (name = 'A', output = 'Implemented and verified.') => {
    const w = worker(name)
    assert.ok(w.run?.turn)
    w.run.output = output
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const version = (key) => c.snapshot().projects[0].tasks.find((task) => task.id === key).assignmentVersion
  return {
    starts,
    answers,
    act,
    restart,
    pauseAt,
    finish,
    worker,
    decision: (text = 'Old contract') => act('note', { text, decision: true }),
    edit: (id, expectedRevision = 1, text = 'New contract') => act('note', { id, expectedRevision, text }),
    assign: (decisionRefs, fields) =>
      act('task', { worker: 'A', title: 'Implement API', decisionRefs, ...fields }),
    task: (key) => p.tasks.find((task) => task.id === key),
    confirmation: (task, id, revision = 2, previousRevision = 1) => ({
      task,
      id,
      revision,
      previousRevision,
      expectedAssignmentVersion: version(task),
    }),
    issues: () => c.snapshot().projects[0].issues.filter((issue) => !issue.closed),
    tool: (name, args, owner = 'A', request) => c.agent(p, worker(owner), name, args, request),
    get project() {
      return p
    },
  }
}

for (const phase of ['bind', 'observe']) {
  test('a decision edited during ' + phase + ' prevents dispatch until one exact confirmation', async (t) => {
    const f = fixture(t)
    const decision = await f.decision()
    const barrier = f.pauseAt(phase)
    const task = await f.assign([pin(decision)])
    assert.ok(barrier.reached())
    await f.edit(decision)
    barrier.release()
    await flush()
    assert.equal(f.worker('A').run, null)
    assert.equal(f.task(task).status, 'waiting')
    assert.equal(f.task(task).attempts?.length ?? 0, 0)
    assert.equal(f.starts.length, 0)
    assert.deepEqual(
      f.issues().map((i) => i.kind),
      ['decision change'],
    )
    assert.equal(f.project.issues.length, 0)
    const request = { key: id(), ...f.confirmation(task, decision) }
    await Promise.all([f.act('confirmDecision', request), f.act('confirmDecision', request)])
    await f.act('confirmDecision', request)
    assert.equal(f.starts.length, 1)
    assert.equal(f.task(task).attempts.length, 1)
    assert.deepEqual(f.task(task).attempts[0].decisionRefs, [pin(decision, 2)])
    assert.match(context(f.starts[0]), /New contract/)
    assert.doesNotMatch(context(f.starts[0]), /Old contract/)
    assert.equal(f.issues().length, 0)
  })
}

test('changes hold only the affected work, preserve task dependencies and reject stale edits after restart', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  const decision = await f.decision()
  const dep = await f.assign([], { title: 'Plan tests', worker: 'B' })
  const task = await f.assign([pin(decision)], { deps: [dep] })
  const edit = { id: task, worker: 'A', title: 'Implement endpoint', deps: [dep] }
  const request = { key: id(), id: decision, expectedRevision: 1, text: 'Second contract' }
  await f.act('note', request)
  await f.act('note', request)
  await f.edit(decision, 2, 'Old contract')
  await f.restart()
  await f.act('note', request)
  assert.equal(f.project.notes[0].history.length, 2)
  await assert.rejects(f.edit(decision), /changed/)
  await assert.rejects(f.act('deleteNote', { id: decision, expectedRevision: 2 }), /changed/)
  await assert.rejects(f.act('confirmDecision', f.confirmation(task, decision)), /changed/)
  await assert.rejects(f.act('editTask', { ...edit, decisionRefs: [pin(decision, 3)] }), /confirm/)
  await f.act('editTask', edit)
  assert.deepEqual(f.task(task).decisionRefs, [pin(decision)])
  await f.assign([], { title: 'Unrelated task' })
  await f.act('pause', { paused: false })
  assert.equal(f.starts.length, 2)
  assert.equal(f.task(task).status, 'waiting')
  await f.finish()
  assert.equal(f.starts.length, 2)
  const approve = { ...f.confirmation(task, decision, 3), key: id() }
  await f.act('confirmDecision', approve)
  assert.equal(f.task(task).status, 'waiting')
  assert.equal(f.issues().length, 0)
  await assert.rejects(f.act('confirmDecision', f.confirmation(task, decision, 3)), /changed/)
  await assert.rejects(
    f.act('editTask', { ...edit, expectedDecisionRefs: [pin(decision)], decisionRefs: [] }),
    /changed/,
  )
  assert.deepEqual(f.task(task).decisionRefs, [pin(decision, 3)])
  await f.finish('B')
  await f.act('confirmDecision', approve)
  assert.equal(f.starts.length, 3)
  assert.equal(f.worker('A').run.task, task)
  assert.deepEqual(f.task(task).attempts[0].decisionRefs, [pin(decision, 3)])
})

test('an active turn can finish but its review must acknowledge the latest decisions before releasing dependants', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  const dep = await f.assign([], { title: 'Check API', worker: 'B', deps: [task] })
  await f.edit(decision)
  assert.equal(f.task(task).status, 'working')
  assert.deepEqual(
    f.issues().map((i) => i.kind),
    ['decision change'],
  )
  await assert.rejects(f.act('confirmDecision', f.confirmation(task, decision)), /changed/)
  await f.finish()
  assert.equal(f.task(task).status, 'blocked')
  assert.equal(f.task(dep).status, 'waiting')
  const [issue] = f.issues()
  assert.equal(issue.kind, 'review')
  assert.deepEqual(issue.reviewChanges, [pin(decision, 2)])
  const approval = { id: issue.id, answer: 'Accept result' }
  await assert.rejects(f.act('resolve', approval), /changed/)
  await f.edit(decision, 2, 'Third contract')
  await f.restart()
  await assert.rejects(f.act('resolve', { ...approval, reviewChanges: issue.reviewChanges }), /changed/)
  assert.equal(f.starts.length, 1)
  assert.equal(f.issues().length, 1)
  const { reviewChanges, reason } = f.issues()[0]
  assert.match(reason, /v3/)
  assert.doesNotMatch(reason, /v2/)
  assert.deepEqual(reviewChanges, [pin(decision, 3)])
  const request = { ...approval, reviewChanges, key: id() }
  await f.act('resolve', request)
  await f.act('resolve', request)
  assert.equal(f.task(task).status, 'completed')
  assert.deepEqual(f.task(task).decisionRefs, [pin(decision)])
  assert.deepEqual(f.task(task).attempts[0].decisionRefs, [pin(decision)])
  assert.equal(f.worker('B').run.task, dep)
  await f.finish('B')
  await f.edit(decision, 3, 'Fourth contract')
  await f.restart()
  await f.act('resolve', request)
  assert.equal(f.starts.length, 2)
  assert.equal(f.issues().length, 0)
  assert.equal(f.task(task).status, 'completed')
})

test('requesting changes to a result does not confirm the decision edited during final inspection', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  const barrier = f.pauseAt('observe')
  const finishing = f.finish()
  assert.ok(barrier.reached())
  await f.edit(decision)
  barrier.release()
  await finishing
  const [review] = f.issues()
  assert.equal(review.kind, 'review')
  await f.act('resolve', { id: review.id, answer: 'Add coverage', revise: true })
  assert.equal(f.task(task).status, 'waiting')
  assert.equal(f.starts.length, 1)
  await f.act('confirmDecision', f.confirmation(task, decision))
  assert.equal(f.starts.length, 2)
  assert.ok(f.starts[1].input[0].text.endsWith('Add coverage'))
  assert.equal(f.worker('A').chat.find((m) => m.id === f.worker('A').run.key).text, f.starts[1].input[0].text)
  assert.doesNotMatch(context(f.starts[1]), /Add coverage/)
  assert.deepEqual(
    f.task(task).attempts.map((a) => a.decisionRefs),
    [[pin(decision)], [pin(decision, 2)]],
  )
})

test('withdrawal keeps interruption recovery on hold until explicit replacement, without leaking old text', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  await f.edit(decision)
  const remove = { id: decision, expectedRevision: 2, key: id() }
  await f.act('deleteNote', remove)
  await f.restart()
  await f.act('deleteNote', remove)
  assert.equal(f.task(task).status, 'interrupted')
  assert.equal(f.starts.length, 1)
  assert.equal(f.project.notes[0].revision, 3)
  assert.equal(f.project.notes[0].withdrawn, true)
  const [issue] = f.issues()
  const request = { id: issue.id, answer: 'Resume', key: id() }
  await f.act('resolve', request)
  await f.act('resolve', request)
  await f.restart()
  assert.equal(f.starts.length, 1)
  assert.equal(f.task(task).status, 'waiting')
  assert.match(f.issues()[0].reason, /withdrawn/)
  await assert.rejects(f.act('confirmDecision', f.confirmation(task, decision, 3)), /withdrawn/)
  await assert.rejects(f.assign([pin(decision, 3)]), /withdrawn/)
  const replacement = await f.decision('Replacement contract')
  assert.equal(f.starts.length, 1)
  await f.act('editTask', {
    id: task,
    worker: 'A',
    title: 'Implement API',
    decisionRefs: [pin(replacement)],
  })
  assert.equal(f.starts.length, 2)
  assert.deepEqual(
    f.task(task).attempts.map((a) => a.decisionRefs),
    [[pin(decision)], [pin(replacement)]],
  )
  for (const visible of [context(f.starts[1]), JSON.stringify(f.tool('relay_team'))]) {
    assert.match(visible, /Replacement contract/)
    assert.doesNotMatch(visible, /Old contract|New contract/)
  }
})

test('a pinned decision beyond the recent ten reaches its assignment without exposing past versions or unrelated notes', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  await f.edit(decision)
  await f.decision('Unrelated old decision')
  for (let i = 0; i < 10; i++) await f.decision('Convention ' + i)
  const latest = await f.decision('Hidden earlier wording')
  await f.edit(latest, 1, 'Current wording')
  const findings = f.tool('relay_team')
  assert.ok(findings.findings.some((n) => n.id === latest && n.text === 'Current wording'))
  assert.ok(findings.findings.every((n) => !('history' in n)))
  assert.doesNotMatch(JSON.stringify(findings), /Hidden earlier wording|Old contract|New contract/)
  await f.assign([pin(decision, 2)])
  await f.assign([], { worker: 'B', title: 'Prepare tests' })
  assert.match(context(f.starts[0]), /New contract/)
  assert.ok(context(f.starts[0]).includes(decision))
  assert.doesNotMatch(context(f.starts[1]), /New contract/)
  for (const start of f.starts) {
    assert.match(context(start), /Current wording/)
    assert.doesNotMatch(context(start), /Hidden earlier wording|Old contract|Unrelated old decision/)
  }
})

test('a peer reply stays attached to its waiting assignment across a revision and restart, then arrives once', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  const { message } = f.tool('relay_send', { to: 'B', text: 'Which field?', kind: 'question' })
  await flush()
  await f.finish()
  assert.equal(f.task(task).status, 'waiting')
  await f.edit(decision)
  await f.finish('B', 'Use displayName')
  await f.restart()
  const [reply] = f.project.messages
  assert.equal(reply.replyTo, message)
  assert.equal(reply.resume, task)
  assert.equal(reply.state, 'sent')
  assert.equal(f.starts.length, 2)
  const request = { key: id(), ...f.confirmation(task, decision) }
  await f.act('confirmDecision', request)
  await f.act('confirmDecision', request)
  assert.equal(f.worker('A').run.task, task)
  assert.equal(f.worker('A').run.delivery, reply.id)
  assert.equal(reply.state, 'received')
  assert.match(f.starts[2].input[0].text, /Use displayName/)
  assert.match(context(f.starts[2]), /New contract/)
  assert.equal(f.worker('A').chat.filter((m) => m.id === reply.id).length, 1)
  await f.finish()
  await f.restart()
  assert.equal(f.task(task).status, 'completed')
  assert.equal(f.starts.length, 3)
})

test('answering a question creates a separate decision and never accepts a revised prerequisite', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  f.tool('relay_decide', { question: 'Allow an alias?', reason: 'Compatibility' })
  await f.finish()
  const [issue] = f.issues()
  assert.equal(issue.kind, 'question')
  await f.edit(decision)
  const reply = { id: issue.id, key: id(), answer: 'Keep the alias' }
  await f.act('resolve', reply)
  await f.act('resolve', reply)
  assert.equal(f.project.notes.length, 2)
  const [answer] = f.project.notes
  assert.notEqual(answer.id, decision)
  assert.equal(answer.issue, issue.id)
  assert.equal(f.task(task).status, 'waiting')
  assert.deepEqual(f.task(task).decisionRefs, [pin(decision), pin(answer.id)])
  assert.equal(f.starts.length, 1)
  await f.edit(answer.id, 1, 'Remove the alias')
  const earlierReview = f.confirmation(task, answer.id)
  await f.act('confirmDecision', f.confirmation(task, decision))
  await f.restart()
  await assert.rejects(f.act('confirmDecision', earlierReview), /assignment changed/i)
  assert.equal(f.task(task).status, 'waiting')
  assert.equal(f.starts.length, 1)
  await f.act('confirmDecision', f.confirmation(task, answer.id))
  assert.equal(f.starts.length, 2)
  assert.match(context(f.starts[1]), /Remove the alias/)
  assert.doesNotMatch(context(f.starts[1]), /Keep the alias/)
})

test('a live answer is returned once within the running turn and cannot acknowledge a changed requirement', async (t) => {
  const f = fixture(t)
  const decision = await f.decision()
  const task = await f.assign([pin(decision)])
  f.tool('relay_decide', { question: 'Allow aliases?', reason: 'Compatibility' }, 'A', 0)
  const [issue] = f.issues()
  await f.edit(decision)
  const reply = { id: issue.id, key: id(), answer: 'Allow aliases' }
  await f.act('resolve', reply)
  await f.act('resolve', reply)
  assert.deepEqual(
    f.answers.map((a) => a.key),
    [0],
  )
  assert.equal(f.task(task).status, 'working')
  assert.deepEqual(f.task(task).decisionRefs, [pin(decision)])
  await f.finish()
  assert.equal(f.issues()[0].kind, 'review')
  assert.deepEqual(f.issues()[0].reviewChanges, [pin(decision, 2)])
  assert.equal(f.starts.length, 1)
})

test('withdrawing a grouped answer holds each continuation and never repeats the withdrawn instruction', async (t) => {
  const f = fixture(t)
  const title = 'Allow an alias?'
  for (const worker of ['A', 'B']) {
    await f.assign([], { worker })
    f.tool('relay_decide', { question: title, reason: 'Compatibility' }, worker)
    await f.finish(worker)
  }
  await f.act('pause', { paused: true })
  const ids = f.issues().map((i) => i.id)
  const reply = { ids, title, answer: 'Delete the alias', key: id() }
  await f.act('resolveGroup', reply)
  await f.act('resolveGroup', reply)
  assert.equal(f.project.notes.length, 1)
  const [answer] = f.project.notes
  assert.equal(answer.sources.length, 2)
  for (const task of f.project.tasks) assert.deepEqual(task.decisionRefs, [pin(answer.id)])
  await f.act('deleteNote', { id: answer.id, expectedRevision: 1 })
  await f.act('pause', { paused: false })
  await f.restart()
  assert.equal(f.starts.length, 2)
  assert.equal(f.issues().length, 2)
  for (const task of f.project.tasks) {
    assert.equal(task.status, 'waiting')
    await f.act('editTask', {
      id: task.id,
      title: task.title,
      worker: task.worker,
      expectedDecisionRefs: [pin(answer.id)],
      decisionRefs: [],
    })
    assert.doesNotMatch(context(f.starts.at(-1)), /Delete the alias/)
  }
  assert.equal(f.starts.length, 4)
})

test('a stale decision confirmation cannot release a reassigned task with a different goal', async (t) => {
  const f = fixture(t)
  await f.act('pause', { paused: true })
  const note = await f.decision()
  const task = await f.assign([pin(note)], { title: 'Review API' })
  await f.edit(note)
  await f.act('pause', { paused: false })
  const approve = f.confirmation(task, note)
  const { expectedAssignmentVersion, ...legacy } = approve
  assert.ok(expectedAssignmentVersion)

  // The decision is still v2, but a second tab has changed the work it governs.
  await f.act('editTask', { id: task, worker: 'B', title: 'Implement API', expectedAssignmentVersion })
  const fresh = f.confirmation(task, note)
  assert.notEqual(fresh.expectedAssignmentVersion, expectedAssignmentVersion)
  assert.equal(f.task(task).status, 'waiting')
  assert.equal(f.starts.length, 0)
  await assert.rejects(f.act('confirmDecision', approve), /assignment changed/i)
  await assert.rejects(f.act('confirmDecision', legacy), /assignment changed/i)
  assert.equal(f.starts.length, 0)
  assert.deepEqual(f.task(task).decisionRefs, [pin(note)])

  await f.act('confirmDecision', fresh)
  assert.equal(f.starts.length, 1)
  assert.equal(f.starts[0].threadId, f.worker('B').codex)
})
