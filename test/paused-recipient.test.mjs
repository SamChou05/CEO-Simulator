import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { pausedRecipient, pausedRecipientIndex } from '../src/attention/pausedRecipient.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/messageExchange.ts', import.meta.url))],
  bundle: true,
  write: false,
  format: 'esm',
})
const { messageLinks } = await import(
  'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
)

function check(p, m, expected) {
  assert.equal(pausedRecipient(p, m), expected)
  assert.equal(pausedRecipientIndex(p)(m), expected)
  assert.equal(messageLinks({ ...p, messages: [m] })(m)?.paused, expected)
}

const recipient = { id: 'B', queuePaused: true }
const project = { workers: [{ id: 'A' }, recipient], issues: [], tasks: [] }
const message = { id: 'm', from: 'A', to: 'B', state: 'sent', task: 't', kind: 'question' }

test('only undelivered, non-deferred messages identify a unique paused recipient', () => {
  for (const kind of ['message', 'question', 'handoff']) {
    check(project, { ...message, kind }, recipient)
  }
  for (const override of [
    { state: 'received' },
    { state: 'acted' },
    { attempt: 'reserved' },
    { failed: true },
    { dismissed: true },
    { defer: true },
    { withdrawnAt: 1 },
    { reservedFor: 'other' },
    { deliveryHold: 'ambiguous' },
  ]) {
    check(project, { ...message, ...override }, undefined)
  }
  for (const workers of [
    [recipient, recipient],
    [{ ...recipient, archived: true }],
    [{ ...recipient, queuePaused: false }],
    [{ ...recipient, run: { delivery: 'm' } }],
    [{ ...recipient, run: { stop: 'cancel' } }],
    [{ ...recipient, run: { planning: true } }],
    [{ ...recipient, run: { deliveries: ['other', 'm'] } }],
    [{ id: 'A', run: { task: 't', stop: 'interrupt' } }, recipient],
  ]) {
    check({ ...project, workers }, message, undefined)
  }
})

test('active reviews take precedence and paused return trips require a ready original task', () => {
  for (const issue of [
    { worker: 'A', task: 't', stop: { questions: ['m'] } },
    { kind: 'exchange', worker: 'A', deliveries: ['other', 'm'] },
    { kind: 'failed', worker: 'B', message: 'm' },
  ]) {
    check({ ...project, issues: [issue] }, message, undefined)
    const resolved = { ...issue, closed: 'Resolved' }
    check({ ...project, issues: [resolved] }, message, recipient)
  }
  const reply = { ...message, kind: 'message', replyTo: 'origin', resume: 'requested' }
  const task = { id: 'requested', worker: 'B', status: 'queued' }
  check({ ...project, tasks: [task] }, reply, recipient)
  for (const tasks of [
    [],
    [task, task],
    [{ ...task, worker: 'A' }],
    ...['working', 'waiting', 'blocked', 'failed', 'interrupted', 'cancelled', 'completed', 'idle'].map(
      (status) => [{ ...task, status }],
    ),
    [{ ...task, waitReason: 'Review required' }],
  ]) {
    check({ ...project, tasks }, reply, undefined)
  }
})

test('question stops match the exact sender and task, including legacy duplicate senders', () => {
  const stop = { worker: 'A', task: 't', stop: { questions: ['m'] } }
  const others = [
    { ...stop, worker: 'C' },
    { ...stop, task: 'other' },
  ]
  check({ ...project, issues: others }, message, recipient)
  check({ ...project, issues: [stop, ...others] }, message, undefined)
  check({ ...project, issues: [stop] }, { ...message, kind: 'handoff' }, recipient)
  const stopping = { id: 'A', run: { task: 't', stop: 'interrupt' } }
  check({ ...project, workers: [stopping, ...project.workers] }, message, undefined)
  check({ ...project, workers: [...project.workers, stopping] }, message, recipient)
})

test('in-flight delivery IDs and resumed work are scoped to the current snapshot', () => {
  const busy = { ...recipient, run: { deliveries: ['other'] } }
  const p = { ...project, workers: [busy], tasks: [{ id: 't', worker: 'B', status: 'queued' }] }
  const lookup = pausedRecipientIndex(p)
  assert.equal(lookup({ ...message, id: 'other' }), undefined)
  assert.equal(lookup(message), busy)
  const reply = { ...message, kind: 'message', resume: 't', receivedAt: 100 }
  check(p, reply, undefined)
  check({ ...p, workers: [recipient] }, reply, recipient)
})

test('messageLinks resolves both directions of queued replies with bounded snapshot scans', (t) => {
  let reads = 0
  const count = (rows) =>
    new Proxy(rows, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) reads++
        return Reflect.get(target, key, receiver)
      },
    })
  const tasks = Array.from({ length: 2000 }, (_, i) => ({ id: 't' + i, worker: 'B', status: 'queued' }))
  const issues = Array.from({ length: 2000 }, (_, i) => ({ message: 'other' + i }))
  issues[0] = { message: 'r0' }
  issues[1] = { deliveries: ['r1'] }
  issues[2] = { message: 'r2', closed: 'Resolved' }
  const pairs = Array.from({ length: 300 }, (_, i) => {
    const question = { ...message, id: 'q' + i, from: 'B', to: 'A', state: 'acted', task: tasks[i].id }
    const reply = {
      id: 'r' + i,
      from: 'A',
      to: 'B',
      kind: 'message',
      state: 'sent',
      replyTo: question.id,
      resume: question.task,
    }
    return [question, reply]
  })
  const lookup = messageLinks({
    workers: count(project.workers),
    tasks: count(tasks),
    issues: count(issues),
    messages: pairs.flat(),
  })
  for (const [i, pair] of pairs.entries()) {
    for (const entry of pair) {
      const links = lookup(entry)
      assert.equal(links.request, tasks[i])
      assert.equal(links.reply, pair[1])
      assert.equal(links.paused, i < 2 ? undefined : recipient)
    }
  }
  t.diagnostic(reads + ' worker, task and issue row reads for 600 lookups')
  assert.ok(reads <= 4 * (tasks.length + issues.length + project.workers.length))
})
