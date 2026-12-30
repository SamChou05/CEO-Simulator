import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Store, makeProject, id } from '../server/store.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { actionReceipt } from '../server/request-digest.mjs'

const mismatch = /request key/i

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Demo fixture', '/fixture', 'main')
  p.workers = ['A', 'B'].map((name) => ({ id: name, name, chat: [] }))
  store.save(p)
  const boot = () => new Coordinator(store, Object.assign(new EventEmitter(), { online: false }))
  const c = boot()
  const action = (type, data) => ({ type, key: id(), project: p.id, ...data })
  return { boot, c, action, p: c.projects[0] }
}

test('a changed assignment cannot reuse another goal’s durable receipt or confirm an edit', async (t) => {
  const { c, boot, action, p } = fixture(t)
  const request = action('task', {
    worker: 'A',
    title: 'Secret draft',
    review: true,
    expected: 'A clean checkout',
  })
  const first = await c.action(request)
  const replay = Object.fromEntries(Object.entries(request).reverse())
  assert.equal(await c.action(replay), first)
  const again = boot()
  assert.equal(await again.action(request), first)
  for (const different of [
    { title: 'Revised' },
    { worker: 'B' },
    { review: false },
    { next: true },
    { type: 'cancel', id: first },
  ]) {
    await assert.rejects(again.action({ ...request, ...different }), mismatch)
  }
  const edit = action('editTask', { worker: 'A', id: first, title: 'Second draft' })
  await again.action(edit)
  await assert.rejects(again.action({ ...edit, context: 'Changed context' }), mismatch)
  assert.equal(again.projects[0].tasks.length, 1)
  assert.equal(again.projects[0].tasks[0].title, 'Second draft')
  assert.doesNotMatch(JSON.stringify(p.calls), /Secret draft|clean checkout/)
})

test('idle chat retries keep their original identity, separate from task creation and steering', async (t) => {
  const { c, boot, action } = fixture(t)
  const chat = action('chat', { worker: 'A', text: '  Plan the release  ' })
  const key = await c.action(chat)
  const restarted = boot()
  assert.equal(await restarted.action(chat), key)
  await assert.rejects(restarted.action({ ...chat, text: 'Do something else' }), mismatch)
  await assert.rejects(restarted.action({ ...chat, type: 'task', title: 'Plan the release' }), mismatch)
  assert.equal(restarted.projects[0].tasks.length, 1)
})

test('the same stored key cannot confirm contradictory queue changes or a different brief entry', async (t) => {
  const { c, boot, action } = fixture(t)
  const task = await c.action(action('task', { worker: 'A', title: 'One' }))
  const second = await c.action(action('task', { worker: 'B', title: 'Two' }))
  const cancel = action('cancel', { id: task })
  const note = action('note', { text: 'One exact decision', decision: true })
  await c.action(cancel)
  await c.action(note)
  const again = boot()
  await again.action(note)
  await again.action(cancel)
  await assert.rejects(again.action({ ...cancel, id: second }), mismatch)
  await assert.rejects(again.action({ ...note, text: 'Another decision' }), mismatch)
  assert.equal(again.projects[0].tasks.find((x) => x.id === second).status, 'queued')
  assert.equal(again.projects[0].notes.length, 1)
})

test('an in-flight request coalesces exact duplicates only', async (t) => {
  const { c, action } = fixture(t)
  const gate = Promise.withResolvers()
  const request = action('runCheck', { id: 'task', approval: 'first' })
  let starts = 0
  c.checks.start = async () => {
    starts++
    return gate.promise
  }
  const original = c.action(request)
  const same = c.action({ ...request })
  const conflict = c.action({ ...request, approval: 'second' })
  const other = c.action({ ...request, type: 'task', worker: 'A', title: 'Incorrect' })
  gate.resolve('run')
  const [a, b, x, y] = await Promise.allSettled([original, same, conflict, other])
  assert.equal(starts, 1)
  assert.equal(a.value, 'run')
  assert.deepEqual(a, b)
  for (const row of [x, y]) {
    assert.equal(row.status, 'rejected')
    assert.match(row.reason.message, mismatch)
  }
})

test('review lookups confirm only the exact durable action and never run it again', async (t) => {
  const { c, p, boot, action } = fixture(t)
  const check = action('runCheck', { task: 'task', review: 'preview', fingerprint: 'build' })
  const reply = action('resolve', { id: 'review', revise: true, answer: 'Check zero quantities.' })
  const other = action('task', { worker: 'A', title: 'Not a review' })
  const lookup = (original) => action('readReviewReceipt', { original })
  let executions = 0
  c.checks.start = async () => {
    executions++
    return 'verification'
  }
  assert.equal(await c.action(lookup(check)), null)
  assert.equal(await c.action(check), 'verification')
  p.calls['action:' + reply.key] = actionReceipt(reply)
  assert.equal(await c.action(lookup(reply)), null)
  await c.action(other)
  const next = boot()
  const before = JSON.stringify(next.projects)
  assert.deepEqual(await next.action(lookup(reply)), { key: reply.key, result: null })
  assert.deepEqual(await next.action(lookup(check)), { key: check.key, result: 'verification' })
  for (const mismatch of [
    other,
    { ...check, key: id() },
    { ...check, fingerprint: 'different' },
    { ...reply, project: id() },
    { ...reply, answer: 'Revised' },
    { ...reply, id: 'another review' },
    { ...reply, revise: false, answer: 'Accept result' },
  ])
    assert.equal(await next.action(lookup(mismatch)), null)
  assert.equal(JSON.stringify(next.projects), before)
  assert.equal(executions, 1)
})

test('a grouped answer binds the receipt to all selected questions, even across restart', async (t) => {
  const { c, p, action, boot } = fixture(t)
  for (const worker of p.workers) {
    const task = await c.action(action('task', { worker: worker.id, title: 'Check' }))
    p.tasks.find((t) => t.id === task).status = 'blocked'
    p.issues.push({
      id: id(),
      at: Date.now(),
      worker: worker.id,
      task,
      kind: 'question',
      title: 'Which policy?',
    })
  }
  const ids = p.issues.map((i) => i.id)
  const group = action('resolveGroup', { ids, title: 'Which policy?', answer: 'Keep existing behavior' })
  const first = await c.action(group)
  assert.deepEqual(first.resolved, ids)
  const again = boot()
  assert.deepEqual(await again.action(group), first)
  await assert.rejects(again.action({ ...group, ids: [...ids].reverse() }), mismatch)
  await assert.rejects(again.action({ ...group, answer: 'Override' }), mismatch)
  assert.equal(again.projects[0].notes.length, 1)
})
