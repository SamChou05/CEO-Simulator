import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'

test('queue changes persist without preempting a turn, another queue or a dependency', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  let c = new Coordinator(db, new EventEmitter())
  const act = (type, args) => c.action({ type, project: 'demo', key: id(), ...args })
  const project = () => c.projects.find((p) => p.demo)
  const current = project().tasks.find((t) => t.worker === 'Nova')
  const first = await act('task', { worker: 'Nova', title: 'First' })
  const other = await act('task', { worker: 'Fern', title: 'Other queue' })
  const waiting = await act('task', { worker: 'Nova', title: 'Waiting for first', deps: [first] })
  const urgent = await act('task', { worker: 'Nova', title: 'Urgent' })
  await assert.rejects(act('prioritize', { id: waiting, worker: 'Nova' }), /ready tasks/)
  await assert.rejects(act('prioritize', { id: current.id, worker: 'Nova' }), /ready tasks/)
  await assert.rejects(act('prioritize', { id: first, worker: 'Fern' }), /changed owners/)
  const request = { id: urgent, worker: 'Nova', key: id() }
  await act('prioritize', request)
  await act('prioritize', request)
  assert.equal(current.status, 'working')
  assert.equal(project().events.filter((e) => e.text.includes('front of the queue')).length, 1)
  c = new Coordinator(db, new EventEmitter())
  assert.deepEqual(
    project()
      .tasks.slice(-4)
      .map((x) => x.id),
    [urgent, other, waiting, first],
  )
  await act('complete', { id: current.id })
  assert.equal(project().tasks.find((t) => t.id === urgent).status, 'working')
  assert.equal(project().tasks.find((t) => t.id === waiting).status, 'waiting')
  assert.equal(project().tasks.find((t) => t.id === first).status, 'queued')
})
