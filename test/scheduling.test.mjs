import assert from 'node:assert/strict'
import test from 'node:test'
import { schedule, validateDeps, waitForChildren } from '../server/scheduling.mjs'

const assignment = (id, fields) => ({ id, worker: 'A', status: 'queued', deps: [], ...fields })

test('validation deduplicates direct prerequisites in order without adding transitive dependencies', () => {
  const base = assignment('base')
  const p = {
    tasks: [base, assignment('web', { deps: ['base'] }), assignment('api', { deps: ['base'] })],
  }
  const deps = ['api', 'web', 'api']
  assert.deepEqual(validateDeps(p, deps, 'qa'), ['api', 'web'])
  assert.deepEqual(deps, ['api', 'web', 'api'])
  assert.throws(() => validateDeps(p, 'web', 'qa'), /list of tasks/)
  assert.throws(() => validateDeps(p, ['other'], 'qa'), /Task not found/)
  base.status = 'cancelled'
  assert.throws(() => validateDeps(p, deps, 'qa'), /cancelled/)
})

test('a dependency cycle through a delegated task is caught before the lead ends its planning turn', () => {
  const lead = assignment('lead', { status: 'working' })
  const child = assignment('api', { parent: 'lead', deps: ['schema'] })
  const p = { tasks: [lead, child, assignment('schema'), assignment('ui', { deps: ['lead'] })] }
  assert.throws(() => validateDeps(p, ['ui'], 'schema'), /circular/)
  assert.deepEqual(lead.deps, [])
  child.status = 'cancelled'
  assert.deepEqual(validateDeps(p, ['ui'], 'schema'), ['ui'])
})

test('delegation records each child once and cancellation releases only its own lead for review', () => {
  const lead = assignment('lead', { status: 'working', deps: ['plan'] })
  const qa = assignment('qa', { deps: ['api'] })
  const ui = assignment('ui', { parent: 'lead', status: 'blocked' })
  const p = {
    tasks: [
      lead,
      assignment('plan', { status: 'completed' }),
      assignment('api', { parent: 'lead', status: 'cancelled' }),
      ui,
      qa,
    ],
  }
  assert.equal(waitForChildren(p, lead), true)
  assert.equal(waitForChildren(p, lead), false)
  assert.deepEqual(lead.deps, ['plan', 'api', 'ui'])
  assert.match(lead.continuation, /Review delegated results/)
  schedule(p)
  assert.equal(lead.status, 'waiting')
  ui.status = 'completed'
  schedule(p)
  assert.equal(lead.status, 'queued')
  assert.equal(qa.status, 'waiting')
})

test('a peer reply releases only the matching hold and cannot bypass a checkout check', () => {
  const prerequisite = assignment('api', { status: 'completed' })
  const consumer = assignment('qa', { peer: true, deps: ['api'], codeDeps: ['api'] })
  const worker = { id: 'A', run: { checking: true, task: 'qa' } }
  const question = { from: 'A', task: 'qa', state: 'received', kind: 'question' }
  const p = {
    workers: [worker],
    tasks: [prerequisite, consumer],
    messages: [question, { ...question, task: 'other' }, { ...question, dismissed: true }],
  }
  schedule(p)
  assert.equal(consumer.status, 'waiting')
  question.state = 'acted'
  schedule(p)
  assert.equal(consumer.status, 'waiting')
  consumer.waitReason = 'Checkout has changed'
  worker.run = null
  schedule(p)
  assert.equal(consumer.status, 'waiting')
  delete consumer.waitReason
  question.state = 'received'
  schedule(p)
  assert.equal(consumer.status, 'waiting')
  question.state = 'acted'
  schedule(p)
  assert.equal(consumer.status, 'queued')
})

test('scheduling clears obsolete checkout holds without reopening active or finished assignments', () => {
  const states = ['working', 'blocked', 'completed', 'cancelled', 'interrupted', 'failed']
  const tasks = states.map((status) => assignment(status, { status, waitReason: 'Previous attempt' }))
  schedule({ tasks })
  assert.deepEqual(
    tasks.map((t) => t.status),
    states,
  )
  assert.ok(tasks.every((t) => !('waitReason' in t)))
})
