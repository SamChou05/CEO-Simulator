import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewIntegration } from '../server/integration-review.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(view = 'requirements') {
  const dev = { id: 'dev', cwd: '/fixture-dev' }
  const qa = { id: 'qa' }
  const snapshot = (hex) => ({ branch: 'api', revision: hex.repeat(40), dirty: false })
  const attempt = {
    id: 'run',
    turn: 'turn',
    status: 'completed',
    worker: dev.id,
    cwd: dev.cwd,
    before: snapshot('a'),
    after: snapshot('b'),
  }
  const producer = {
    id: 'api',
    title: 'Build API',
    worker: dev.id,
    status: 'completed',
    deps: [],
    attempts: [attempt],
  }
  const waiting = {
    id: 'check',
    title: 'Verify API',
    worker: qa.id,
    status: 'waiting',
    deps: [producer.id],
    codeDeps: [producer.id],
  }
  const p = { id: 'atlas', cwd: '/fixture', workers: [dev, qa], tasks: [producer, waiting] }
  const task = view === 'targets' ? producer.id : waiting.id
  const a = { type: 'reviewIntegration', key: 'read', project: p.id, task, view }
  return { p, a, waiting, producer, attempt, qa }
}

test('review requires a matching project, eligible task and view', async () => {
  const { p, a, waiting, producer } = fixture()
  for (const key of ['project', 'task', 'view']) {
    const request = { ...a }
    delete request[key]
    await assert.rejects(reviewIntegration(p, request), 'missing ' + key)
  }
  for (const patch of [
    { project: 'another' },
    { task: 'outside' },
    { task: ['check'] },
    { view: 'history' },
    { view: 'targets' },
    { task: producer.id },
  ]) {
    await assert.rejects(reviewIntegration(p, { ...a, ...patch }), JSON.stringify(patch))
  }
  await assert.rejects(reviewIntegration({ ...p, demo: true }, a))
  waiting.status = 'queued'
  await assert.rejects(reviewIntegration(p, a))
  waiting.status = 'waiting'
  waiting.deps.length = 0
  await assert.rejects(reviewIntegration(p, a))
  waiting.deps.push(producer.id)
  waiting.codeDeps.length = 0
  await assert.rejects(reviewIntegration(p, a))
})

test('review rejects caller-supplied checkout and revision selectors in either view', async () => {
  for (const view of ['requirements', 'targets']) {
    const { p, a } = fixture(view)
    for (const key of ['path', 'target', 'cwd', 'refs', 'worker', 'revision', 'branch']) {
      await assert.rejects(reviewIntegration(p, { ...a, [key]: 'dev' }), view + ' ' + key)
    }
  }
})

test('missing producer and worker IDs fail closed without dropping prerequisites', async () => {
  const { p, a, waiting } = fixture()
  waiting.deps.push('removed')
  waiting.codeDeps.push('removed')
  waiting.worker = 'unknown'
  const before = structuredClone(p)
  const review = await reviewIntegration(p, a)
  assert.deepEqual(p, before)
  assert.equal(review.targets[0].project, false)
  const { items } = review.targets[0]
  assert.deepEqual(
    items.map((item) => item.task),
    waiting.codeDeps,
  )
  for (const item of items) {
    assert.equal(item.status, 'unverifiable')
    assert.ok(item.reason.trim())
  }
})

test('unborn and unrelated checkouts expose no paths or verified target revisions', async (t) => {
  const { p, a, qa, waiting, attempt } = fixture('targets')
  p.cwd = temporaryRepository(t)
  qa.cwd = temporaryRepository(t)
  await assert.rejects(reviewIntegration(p, { ...a, cwd: qa.cwd }))
  const before = structuredClone(p)
  const review = await reviewIntegration(p, a)
  assert.deepEqual(p, before)
  const output = JSON.stringify(review)
  for (const cwd of [p.cwd, qa.cwd, attempt.cwd]) assert.ok(!output.includes(cwd))
  assert.deepEqual(
    review.targets.map((target) => target.project),
    [true, false],
  )
  assert.deepEqual(review.targets[1].dependents, [waiting.id])
  for (const target of review.targets) {
    assert.equal(target.revision, undefined)
    assert.equal(target.items[0].status, 'unverifiable')
    assert.ok(target.items[0].reason.trim())
  }
})

test('review discards results if scope or recorded proof changes during inspection', async () => {
  // Mutate in place before the first awaited checkout read settles.
  for (const [view, change] of [
    ['requirements', ({ waiting }) => (waiting.title = 'Different assignment')],
    ['requirements', ({ waiting }) => (waiting.worker = 'dev')],
    ['requirements', ({ waiting }) => waiting.codeDeps.pop()],
    ['requirements', ({ attempt }) => (attempt.after.revision = 'c'.repeat(40))],
    ['targets', ({ producer }) => (producer.status = 'blocked')],
    ['targets', ({ waiting }) => (waiting.status = 'cancelled')],
    ['targets', ({ qa }) => (qa.cwd = '/fixture-qa')],
  ]) {
    const f = fixture(view)
    const pending = reviewIntegration(f.p, f.a)
    change(f)
    await assert.rejects(pending, /changed/i, String(change))
  }
})
