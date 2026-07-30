import assert from 'node:assert/strict'
import test from 'node:test'
import { pausedRecipient } from '../src/attention/pausedRecipient.mjs'

const recipient = { id: 'B', queuePaused: true }
const project = { workers: [{ id: 'A' }, recipient], issues: [], tasks: [] }
const message = { id: 'm', from: 'A', to: 'B', state: 'sent', task: 't', kind: 'question' }

test('only undelivered, non-deferred messages identify a unique paused recipient', () => {
  for (const kind of ['message', 'question', 'handoff']) {
    assert.equal(pausedRecipient(project, { ...message, kind }), recipient)
  }
  for (const override of [
    { state: 'received' },
    { state: 'acted' },
    { attempt: 'reserved' },
    { failed: true },
    { dismissed: true },
    { defer: true },
  ]) {
    assert.equal(pausedRecipient(project, { ...message, ...override }), undefined)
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
    assert.equal(pausedRecipient({ ...project, workers }, message), undefined)
  }
})

test('active reviews take precedence and paused return trips require a ready original task', () => {
  for (const issue of [
    { worker: 'A', task: 't', stop: { questions: ['m'] } },
    { kind: 'exchange', worker: 'A', deliveries: ['other', 'm'] },
    { kind: 'failed', worker: 'B', message: 'm' },
  ]) {
    assert.equal(pausedRecipient({ ...project, issues: [issue] }, message), undefined)
    const resolved = { ...issue, closed: 'Resolved' }
    assert.equal(pausedRecipient({ ...project, issues: [resolved] }, message), recipient)
  }
  const reply = { ...message, kind: 'message', replyTo: 'origin', resume: 'requested' }
  const task = { id: 'requested', worker: 'B', status: 'queued' }
  assert.equal(pausedRecipient({ ...project, tasks: [task] }, reply), recipient)
  for (const tasks of [
    [],
    [task, task],
    [{ ...task, worker: 'A' }],
    [{ ...task, status: 'failed' }],
    [{ ...task, waitReason: 'Review required' }],
  ]) {
    assert.equal(pausedRecipient({ ...project, tasks }, reply), undefined)
  }
})
