import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { setImmediate as flush, setTimeout as delay } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const [index, cycles] = process.argv.slice(2).map(Number)
assert.ok(process.send && process.cwd() === process.env.HOME, 'Run node scripts/soak.mjs.')
const store = new Store(join(process.cwd(), '.git', 'relay.sqlite'))
if (index === 0) store.save(makeProject('Soak', process.cwd(), 'main'))

const threadId = '11111111-1111-4111-8111-111111111111'
const starts = []
const answers = []
const client = Object.assign(new EventEmitter(), {
  online: true,
  signedIn: true,
  async rpc(method, params) {
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: threadId, status: { type: 'idle' } } }
    if (method === 'turn/start') {
      assert.equal(params.threadId, threadId)
      starts.push(params.clientUserMessageId)
      return { turn: { id: id(), status: 'inProgress' } }
    }
    return {}
  },
  answer(key, result) {
    answers.push({ key, result })
  },
})
const coordinator = new Coordinator(store, client)
const [project] = coordinator.projects
const act = async (type, data) => {
  const result = await coordinator.action({ type, project: project.id, key: id(), ...data })
  await flush()
  return result
}
if (index === 0) await act('worker', { name: 'Developer', role: 'Developer' })
const [worker] = project.workers
const taskRequest = (n) => ({ worker: worker.id, key: 'soak-task-' + n, title: 'Inspect sample ' + n })
async function waitFor(condition) {
  const deadline = performance.now() + 10000
  while (!condition()) {
    assert.ok(performance.now() < deadline, 'Timed out awaiting task state in cycle ' + index)
    await delay(5)
  }
}

function requestApproval(n) {
  const turnId = worker.run.turn
  const params = { threadId, turnId }
  const tokenUsage = { total: { totalTokens: n * 5 }, last: { totalTokens: 5 } }
  for (let i = 0; i < 2; i++)
    client.emit('event', { method: 'thread/tokenUsage/updated', params: { ...params, tokenUsage } })
  client.emit('request', {
    method: 'item/commandExecution/requestApproval',
    id: 7,
    params: { ...params, command: 'Fixture only', itemId: 'command' },
  })
  return project.issues.find((issue) => issue.kind === 'permission' && !issue.closed).id
}

if (index > 0) {
  const previous = project.tasks.at(-1)
  const expired = project.issues.find((issue) => issue.kind === 'permission' && issue.task === previous.id)
  assert.equal(expired.closed, 'Expired')
  assert.equal(previous.status, 'interrupted')
  assert.equal(await act('task', taskRequest(index - 1)), previous.id)
  assert.equal(starts.length, 0)
  const retry = { id: previous.id, key: 'soak-resume-' + index }
  await act('resume', retry)
  await act('resume', retry)
  await waitFor(() => worker.run?.turn)
  assert.equal(starts.length, 1)
  const current = requestApproval(index * 2)
  await assert.rejects(act('resolve', { id: expired.id, answer: 'Allow once' }))
  assert.deepEqual(answers, [])
  await act('resolve', { id: current, answer: 'Decline' })
  assert.deepEqual(answers, [{ key: 7, result: { decision: 'decline' } }])
  const turnId = worker.run.turn
  const item = { type: 'agentMessage', id: 'reply', phase: 'final_answer', text: 'Result ' + index }
  client.emit('event', { method: 'item/completed', params: { threadId, turnId, item } })
  const turn = { id: turnId, status: 'completed' }
  for (let i = 0; i < 2; i++) {
    client.emit('event', { method: 'turn/completed', params: { threadId, turn } })
    await flush()
  }
  await waitFor(() => previous.status === 'completed')
  assert.equal(previous.result, item.text)
  assert.equal(previous.status, 'completed')
}

if (index < cycles) {
  const request = taskRequest(index)
  const task = await act('task', request)
  assert.equal(await act('task', request), task)
  await waitFor(() => worker.run?.turn)
  requestApproval(index * 2 + 1)
  const [saved] = store.load()
  assert.equal(saved.tasks.at(-1).status, 'blocked')
  // Hold the active writer lock until our parent kills the process.
  process.once('disconnect', () => process.exit(1))
  process.send({ index, starts })
} else {
  const [saved] = store.load()
  const [meter] = coordinator.snapshot().projects[0].usage.workers
  assert.equal(saved.tasks.length, cycles)
  assert.equal(saved.issues.filter((issue) => !issue.closed).length, 0)
  assert.equal(meter.turns, cycles * 2)
  assert.equal(meter.tokens, cycles * 10)
  const attempts = saved.tasks.flatMap((task, i) => {
    assert.equal(task.result, 'Result ' + (i + 1))
    assert.deepEqual(
      task.attempts.map((attempt) => attempt.status),
      ['interrupted', 'completed'],
    )
    assert.deepEqual(
      task.attempts.map((attempt) => attempt.meter.tokens),
      [5, 5],
    )
    return task.attempts.map((attempt) => attempt.id)
  })
  assert.equal(store.db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
  const history = store.history(saved).length
  store.close()
  process.send({ index, starts, attempts, tasks: saved.tasks.length, tokens: meter.tokens, history })
}
