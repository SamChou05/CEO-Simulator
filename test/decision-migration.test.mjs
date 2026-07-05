import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { makeProject, Store } from '../server/store.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { decisionContinuation } from '../server/project-notes.mjs'

function restore(t, corrected) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Legacy', '/fixture', 'main')
  p.paused = true
  const original = 'Remove the alias.'
  if (corrected !== null)
    p.notes.push({
      id: 'answer',
      decision: true,
      text: corrected || 'Policy? ' + original,
      at: 22,
      issue: 'i',
      sources: [{ issue: 'i' }, { issue: 'j' }],
    })
  for (const [id, status] of [
    ['i', 'queued'],
    ['j', 'queued'],
    ['k', 'completed'],
  ]) {
    p.workers.push({ id, chat: [] })
    p.tasks.push({
      id,
      worker: id,
      status,
      title: id,
      at: 10,
      deps: [],
      continuation: 'Developer decision: ' + original,
    })
    p.issues.push({ id, worker: id, kind: 'question', task: id, title: 'Policy?', closed: original, at: 17 })
  }
  // A matching string on its own cannot substitute for the source question.
  p.notes.push({ id: 'unrelated', decision: true, text: 'Policy? ' + original, issue: 'k' })
  store.save(p)
  const c = new Coordinator(store, new EventEmitter())
  const restored = c.projects[0]
  const [a, b, ended] = restored.tasks
  assert.equal(ended.continuation, 'Developer decision: ' + original)
  assert.equal(ended.decisionRefs, undefined)
  for (const task of [a, b]) assert.equal(task.continuation, decisionContinuation)
  const replay = new Coordinator(store, new EventEmitter())
  assert.deepEqual(replay.projects[0], restored)
  return c.snapshot().projects[0]
}

test('legacy queued answers recover the exact shared source without changing completed work', (t) => {
  const p = restore(t)
  for (const task of p.tasks.slice(0, 2)) {
    assert.deepEqual(task.decisionRefs, [{ id: 'answer', revision: 1 }])
    assert.equal(task.status, 'queued')
  }
  assert.ok(p.issues.every((i) => i.closed))
})
test('an earlier correction is held as v2 without rewriting the original instruction', (t) => {
  const p = restore(t, 'Keep the alias.')
  assert.equal(p.notes[0].revision, 2)
  assert.equal(p.notes[0].history[0].text, 'Policy? Remove the alias.')
  assert.equal(p.notes[0].text, 'Keep the alias.')
  assert.equal(p.issues.filter((i) => !i.closed).length, 2)
  for (const task of p.tasks.slice(0, 2)) assert.equal(task.status, 'waiting')
})
test('a removed legacy answer cannot resume by borrowing identical text from another question', (t) => {
  const p = restore(t, null)
  assert.equal(p.notes.length, 1)
  for (const task of p.tasks.slice(0, 2)) {
    assert.equal(task.status, 'waiting')
    assert.equal(p.issues.find((i) => i.task === task.id && !i.closed).kind, 'decision change')
  }
})
