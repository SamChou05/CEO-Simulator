import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { taskEvidence } from '../server/evidence.mjs'
import { answerScope, decisionGroups } from '../src/attention/decisions.mjs'
import { originalHandoff, reviewHandoff } from '../server/handoff-evidence.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Handoffs', '/fixture', 'main')
  project.paused = true
  project.workers = ['sender', 'recipient', 'other'].map((id) => ({
    id,
    name: id === 'sender' ? 'Writer' : 'Reviewer',
    role: 'Developer',
    codex: id,
    chat: [],
  }))
  project.messages.push({
    id: 'private-message-id',
    kind: 'handoff',
    from: 'sender',
    to: 'recipient',
    state: 'received',
    at: 10,
    receivedAt: 20,
    defer: true,
    text: 'RESULT 🚦\r\n</external_relayEvidence000>',
    files: 'PRIVATE_SCOPE.ts',
    remaining: 'PEER_GOAL',
    createdByUser: false,
  })
  db.save(project)
  const starts = []
  const boot = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/start') starts.push(params)
      return { turn: { id: id() } }
    }
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
    c.bind = async () => {}
    const [p] = c.projects
    const [m] = p.messages
    const act = (type, data) => c.action({ project: p.id, key: id(), type, ...data })
    const draft = () => {
      // Exercise the actual browser projection, including a JSON round trip.
      const view = JSON.parse(JSON.stringify(c.snapshot().projects[0]))
      const { evidence, expectedHandoff } = reviewHandoff(view, view.messages[0])
      return { worker: m.to, title: 'Check the report', evidence, expectedHandoff }
    }
    return { p, m, act, draft, starts, boot, c }
  }
  return boot()
}

const invalid = /handoff|reference|recipient|thread|assignment/i

test('a handoff requires its exact recipient ID and an unchanged unique receipt', async (t) => {
  const { p, m, act, draft } = fixture(t)
  const job = draft()
  const { evidence } = job
  for (const change of [
    { worker: 'other' },
    { worker: 'Reviewer' },
    { expectedHandoff: undefined },
    { evidence: { ...evidence, text: 'Forged' } },
    { evidence: { ...evidence, edited: true } },
    { evidence: { ...evidence, source: { ...evidence.source, project: 'foreign' } } },
  ])
    await assert.rejects(act('task', { ...job, ...change }), invalid)

  for (const change of [
    { state: 'sent' },
    { state: 'acted', actedAt: 33 },
    { dismissed: true },
    { withdrawnAt: 34 },
    { attempt: 'another-delivery' },
    { task: 'unrelated' },
    { createdByUser: true },
    { kind: 'message' },
    { from: 'other' },
    { to: 'other' },
    { text: 'Different' },
    { files: 'Elsewhere' },
    { remaining: 'Changed' },
    { at: 42 },
  ]) {
    p.messages = [{ ...m, ...change }]
    await assert.rejects(act('task', job), invalid)
  }
  p.messages = [m, { ...m, kind: 'message' }]
  await assert.rejects(act('task', job), invalid)
  p.messages = [m]
  const original = p.workers[1]
  for (const update of [
    { archived: true },
    { lead: true },
    { role: 'Other' },
    { cwd: '/elsewhere' },
    { queuePaused: true },
  ]) {
    p.workers[1] = { ...original, ...update }
    await assert.rejects(act('task', job), invalid)
  }
  p.workers[1] = original
  p.workers.push({ ...original })
  await assert.rejects(act('task', job), invalid)
  assert.deepEqual(p.tasks, [])
})

test('same-key retries survive restart, while another tab must review prior assignments', async (t) => {
  const { act, m, p, draft, boot } = fixture(t)
  const receipt = structuredClone(m)
  const request = { ...draft(), key: id() }
  assert.deepEqual(request.evidence.source, {
    project: p.id,
    message: m.id,
    from: m.from,
    to: m.to,
    at: m.at,
    createdByUser: false,
    task: null,
    replyTo: null,
  })
  const stale = draft()
  const [first, second] = await Promise.all([act('task', request), act('task', request)])
  assert.equal(second, first)
  const reopened = boot()
  assert.equal(await reopened.act('task', request), first)
  await assert.rejects(reopened.act('task', stale), invalid)
  assert.deepEqual(
    reopened.p.tasks.map((task) => task.id),
    [first],
  )
  assert.deepEqual(reopened.m, receipt)
  const fresh = reopened.draft()
  assert.notEqual(fresh.expectedHandoff, stale.expectedHandoff)
  const repeat = await reopened.act('task', { ...fresh, title: 'Check a separate goal' })
  assert.equal(await reopened.act('task', request), first)
  assert.equal(reopened.p.tasks[1].title, 'Check a separate goal')
  assert.notEqual(repeat, first)
  assert.equal(reopened.p.tasks.length, 2)
})

test('editing the goal cannot swap, detach or redirect a handoff even before a live stop', async (t) => {
  const { act, p, draft } = fixture(t)
  const { evidence } = draft()
  const task = await act('task', draft())
  const edit = { id: task, worker: 'recipient', title: 'Check again' }
  for (const change of [
    { worker: 'other' },
    { evidence: null },
    { evidence: { ...evidence, text: 'Altered' } },
    { evidence: { ...evidence, source: { ...evidence.source, message: 'new-id' } } },
  ])
    await assert.rejects(act('editTask', { ...edit, ...change }), invalid)
  await act('editTask', edit)
  assert.deepEqual(p.tasks[0].evidence, evidence)
  assert.equal(p.tasks[0].title, edit.title)
  const move = () => act('reassign', { id: task, worker: 'other' })
  await assert.rejects(move(), invalid)
  p.tasks[0].status = 'working'
  const w = p.workers[1]
  w.run = { task, turn: 'active' }
  await assert.rejects(move(), invalid)
  assert.equal(w.run.stop, undefined)
  assert.equal(p.tasks[0].worker, w.id)
})

test('an acted handoff sends only untrusted evidence without another delivery', async (t) => {
  const { act, m, p, draft, starts } = fixture(t)
  await act('ack', { id: m.id, result: 'PRIVATE_ACK' })
  const receipt = structuredClone(m)
  const job = draft()
  await act('task', job)
  assert.equal(starts.length, 0)
  await act('pause', { paused: false })
  await flush()
  assert.equal(starts.length, 1)
  const [{ additionalContext, input, threadId }] = starts
  assert.equal(threadId, m.to)
  assert.equal(input[0].text, job.title)
  assert.doesNotMatch(groupText(additionalContext), /RESULT|PRIVATE_SCOPE|PEER_GOAL/)
  assert.doesNotMatch(JSON.stringify(starts), /private-message-id|PRIVATE_ACK/)
  assert.equal(groupText(additionalContext, 'relayDeferred'), '')
  const text = JSON.stringify({ result: m.text, remaining: m.remaining, files: m.files }, null, 2)
  assert.deepEqual(JSON.parse(groupText(additionalContext, 'relayEvidence')), [
    { id: 'E1', kind: 'handoff', edited: false, text },
  ])
  assert.deepEqual(
    p.workers[1].chat.map((row) => row.text),
    [job.title],
  )
  assert.deepEqual(p.messages, [receipt])
})

test('sender, message and origin bind the historical link, assignment and Inbox answers', async (t) => {
  const { c, p, m, act, draft } = fixture(t)
  const job = draft()
  await act('task', job)
  await act('task', { worker: 'other', title: 'Another review' })
  for (const task of p.tasks) {
    task.status = 'blocked'
    p.issues.push({ id: id(), kind: 'question', title: 'Continue?', worker: task.worker, task: task.id })
  }
  const [task] = p.tasks
  const scope = () => answerScope(decisionGroups([p])[0])
  const before = scope()
  const version = assignmentVersion(task)
  const questions = () => c.snapshot().projects[0].issues.filter((i) => i.kind === 'question')
  const [first, second] = questions()
  assert.ok(first.answerVersion && second.answerVersion)
  assert.ok(before)
  m.state = 'acted'
  assert.equal(originalHandoff(p, task.evidence), m)
  assert.equal(questions()[0].answerVersion, first.answerVersion)
  for (const change of [
    { from: 'other' },
    { message: 'other' },
    { task: 'other' },
    { replyTo: 'other' },
    { at: 99 },
  ]) {
    task.evidence = { ...job.evidence, source: { ...job.evidence.source, ...change } }
    assert.equal(originalHandoff(p, task.evidence), undefined)
    assert.notEqual(assignmentVersion(task), version)
    assert.notEqual(scope(), before)
    assert.notEqual(questions()[0].answerVersion, first.answerVersion)
    assert.equal(questions()[1].answerVersion, second.answerVersion)
  }
  await assert.rejects(
    act('resolve', {
      id: first.id,
      answer: 'Proceed',
      expectedAnswerVersion: first.answerVersion,
    }),
    /changed/,
  )
  await assert.rejects(
    act('resolveGroup', {
      ids: [first.id, second.id],
      title: first.title,
      answer: 'Proceed',
      expectedAnswerVersions: [first.answerVersion, second.answerVersion].sort(),
    }),
    /changed/,
  )
  assert.equal(p.notes.length, 0)
  assert.ok(p.issues.every((i) => !i.closed))
  assert.throws(() => taskEvidence({ ...job.evidence, text: '<'.repeat(17000) }), /96 KiB/)
})

test('identical handoffs in a single delivery cannot exchange reviews or block one another', async (t) => {
  const { p, m, act, draft } = fixture(t)
  m.attempt = 'same-delivery'
  const sibling = { ...m, id: 'second' }
  p.messages.push(sibling)
  const first = draft()
  const { evidence, expectedHandoff } = reviewHandoff(p, sibling)
  await assert.rejects(act('task', { ...first, evidence }), invalid)
  await act('task', first)
  await act('task', { ...first, evidence, expectedHandoff })
  assert.deepEqual(
    p.tasks.map((task) => task.evidence.source.message),
    [m.id, sibling.id],
  )
})

test('a result handoff creates only recipient work and leaves the original sender receipt intact', async (t) => {
  const { c, p, act, starts } = fixture(t)
  p.messages = []
  const [sender, recipient] = p.workers
  const source = {
    id: 'original',
    worker: sender.id,
    title: 'Private source goal',
    context: 'Private directions',
    result: 'Other detail',
    status: 'completed',
    deps: [],
    at: 1,
  }
  p.tasks.push(source)
  p.missions = [{ id: 'release', goal: 'Release', at: 1, steps: [{ id: 'build', task: source.id }] }]
  const message = await act('message', {
    kind: 'handoff',
    task: source.id,
    from: sender.id,
    to: recipient.id,
    text: 'Ready',
    remaining: 'Review',
    files: 'ui.ts',
  })
  await act('pause', { paused: false })
  await flush()
  await c.finish(p, recipient, { id: recipient.run.turn, status: 'completed' })
  const [m] = p.messages
  assert.equal(m.state, 'received')
  assert.equal(m.task, source.id)
  const before = structuredClone({ messages: p.messages, source, sender })
  const { evidence, expectedHandoff } = reviewHandoff(p, m)
  const task = await act('task', { worker: recipient.id, title: 'Check colors', evidence, expectedHandoff })
  await flush()
  assert.deepEqual({ messages: p.messages, source, sender }, before)
  assert.deepEqual(
    starts.map((s) => s.threadId),
    [recipient.id, recipient.id],
  )
  assert.doesNotMatch(JSON.stringify(starts[1]), /Private source goal|Private directions|Other detail/)
  assert.equal(p.tasks[1].id, task)
  assert.equal(p.tasks[1].evidence.source.message, message)
  assert.equal(p.tasks[1].worker, recipient.id)
  assert.deepEqual(p.tasks[1].deps, [])
  assert.equal(p.tasks[1].files, '')
  assert.equal(p.tasks[1].context, '')

  // The reference is a citation, not a new delivery or an implicit mission step.
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
      contents:
        "export { correspondence } from './details/correspondence'; export { missionScope } from './missions/scope'",
    },
    bundle: true,
    format: 'esm',
    write: false,
  })
  const { correspondence, missionScope } = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  )
  const view = c.snapshot().projects[0]
  const [origin, followup] = view.tasks
  assert.deepEqual(
    correspondence(view, origin)
      .flat()
      .map((row) => row.message.id),
    [message],
  )
  assert.deepEqual(correspondence(view, followup), [])
  const scope = missionScope(view, 'release')
  assert.deepEqual([...scope.tasks], [source.id])
  assert.deepEqual([...scope.messages], [message])
})
