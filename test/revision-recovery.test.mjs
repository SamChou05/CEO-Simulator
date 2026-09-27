import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { actionStarted } from '../server/action-observations.mjs'
import { resumeOutcomes } from '../server/move-outcomes.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

const title = 'Document the API'
const previous = 'Include a sample request.'
const latest = 'Add a sample response.\nShow the version header.'

async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Review', '/fixture', 'main')
  project.workers = [{ id: 'dev', name: 'Dev', codex: 'thread', chat: [] }]
  db.save(project)
  const starts = []
  let c, p, w
  async function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method === 'turn/interrupt') return {}
      assert.equal(method, 'turn/start')
      starts.push(params)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    p = c.projects[0]
    w = p.workers[0]
    client.emit('ready')
    await flush()
  }
  await restart()
  async function act(type, data) {
    const result = await c.action({ type, key: id(), project: p.id, ...data })
    await flush()
    return result
  }
  async function finish(status = 'completed') {
    w.run.output = 'Updated the docs.'
    await c.finish(p, w, { id: w.run.turn, status })
    await flush()
  }
  const task = await act('task', {
    worker: w.id,
    title,
    review: true,
    context: 'Keep public names.',
    expected: 'Updated guide',
  })
  const issue = (kind) => p.issues.find((i) => i.task === task && i.kind === kind && !i.closed)
  const revise = (answer) => act('resolve', { id: issue('review').id, revise: true, answer })
  await finish()
  await revise(previous)
  await finish()
  return {
    starts,
    restart,
    act,
    task,
    finish,
    revise,
    issue,
    get c() {
      return c
    },
    get p() {
      return p
    },
    get w() {
      return w
    },
  }
}

function checkRetry(f) {
  const { input, additionalContext } = f.starts.at(-1)
  const text = input.at(-1).text
  assert.ok(text.slice(0, -latest.length).includes(title), text)
  assert.ok(text.endsWith(latest), text)
  assert.equal(f.w.chat.filter((m) => m.role === 'user').at(-1).text, text)
  const context = groupText(additionalContext)
  assert.match(context, /Keep public names\./)
  assert.match(context, /Updated guide/)
  const all = [...input.map((item) => item.text), context].join('\n')
  assert.equal(all.split(latest).length, 2)
  assert.ok(!all.includes(previous))
  assert.equal(all.match(/Inspect the previous attempt/g)?.length, 1)
}

for (const failure of ['user interrupt', 'failed bind', 'host restart']) {
  const viaTask = failure === 'user interrupt'
  test(`${viaTask ? 'Task' : 'Inbox'} Resume retains only the latest Send back after ${failure}`, async (t) => {
    const f = await fixture(t)
    if (failure === 'failed bind')
      f.c.bind = async () => {
        throw new Error('Thread unavailable')
      }
    await f.revise(latest)
    if (viaTask) {
      await f.act('interrupt', { worker: f.w.id, expectedTurnId: f.w.run.turn })
      await f.finish('interrupted')
    }
    await f.restart()
    const count = failure === 'failed bind' ? 2 : 3
    const status = failure === 'failed bind' ? 'failed' : 'interrupted'
    assert.equal(f.p.tasks[0].status, status)
    assert.equal(f.starts.length, count)
    if (viaTask) await f.act('resume', { id: f.task })
    else await f.act('resolve', { id: f.issue(status).id, answer: 'Resume' })
    assert.equal(f.starts.length, count + 1)
    checkRetry(f)
    await f.finish('failed')
    await f.restart()
    assert.equal(f.starts.length, count + 1)
    await f.act('resume', { id: f.task })
    assert.equal(f.starts.length, count + 2)
    checkRetry(f)
    await f.finish()
    assert.ok(f.issue('review'))
  })
}

test('Resume follows the newer decision without reviving closed review feedback', async (t) => {
  const f = await fixture(t)
  await f.revise(latest)
  f.c.agent(f.p, f.w, 'relay_decide', { question: 'Which version?', reason: 'Public examples' })
  await f.finish()
  await f.act('resolve', { id: f.issue('question').id, answer: 'Use version two' })
  await f.finish('interrupted')
  await f.restart()
  assert.equal(f.starts.length, 4)
  await f.act('resume', { id: f.task })
  assert.equal(f.starts.length, 5)
  const { input, additionalContext } = f.starts.at(-1)
  assert.equal(input.at(-1).text, title)
  const context = groupText(additionalContext)
  assert.match(context, /Use version two/)
  assert.ok(!context.includes(latest))
  assert.ok(!context.includes(previous))
})

test('Resume after restart flags uncertain actions once without copying details or replacing feedback', async (t) => {
  const f = await fixture(t)
  await f.revise(latest)
  for (const kind of ['command', 'file']) {
    const item = { id: 'private-' + kind }
    actionStarted(
      f.c,
      f.p,
      f.w,
      item,
      f.w.run.turn,
      kind,
      kind === 'command' ? 'Running command' : 'Editing files',
      'Sensitive details',
    )
  }
  await f.finish('interrupted')
  await f.restart()
  const [project] = f.c.snapshot().projects
  const [task] = project.tasks
  const review = resumeOutcomes(project, task)
  assert.equal(review.rows.length, 2)
  await f.act('resolve', {
    id: f.issue('interrupted').id,
    answer: 'Resume',
    expectedAttemptId: task.attempts.at(-1).id,
    expectedAssignmentVersion: task.assignmentVersion,
    reviewedOutcomes: review.review,
  })
  assert.equal(f.starts.length, 4)
  checkRetry(f)
  const packet = f.starts.at(-1)
  const context = groupText(packet.additionalContext)
  assert.equal(context.match(/Unconfirmed outcomes from this thread/g)?.length, 1)
  assert.match(context, /1 command and 1 file change\. Verify their effects/)
  assert.doesNotMatch(
    JSON.stringify(packet),
    /Sensitive details|private-command|private-file|reviewedOutcomes/,
  )
  await f.finish()
  await f.revise('Use the new copy')
  assert.doesNotMatch(groupText(f.starts.at(-1).additionalContext), /Unconfirmed outcomes/)
})
