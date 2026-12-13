import assert from 'node:assert/strict'
import test from 'node:test'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { firstTurns, forecastInputs } from '../src/missions/firstTurns.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'

const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
const work = { ...primary, id: 'work', name: 'Work' }
const stage = (worker) => ({ id: worker, worker, title: worker, files: worker, deps: [], codeDeps: [] })

function project() {
  const workers = [
    { id: 'implicit' },
    { id: 'personal', accountId: 'default' },
    { id: 'team', accountId: 'work' },
  ]
  return {
    workers,
    cwd: '/fixture',
    tasks: [],
    messages: [],
    issues: [],
    usage: { limits: { concurrent: 1 }, workers: workers.map(({ id }) => ({ worker: id, active: false })) },
  }
}

function forecast(p, accounts, steps = p.workers.map((w) => stage(w.id)), limit) {
  const info = capacityPreview(p, steps, { online: true, signedIn: true, accounts })
  const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
  return firstTurns(queue, steps, info, scope, limit)
}

test('each stage uses its own account and an unbound agent uses Default, even at a trial cap', () => {
  const p = project()
  const accounts = [work, { ...primary, online: false, signedIn: false }]
  const actual = forecast(p, accounts)
  assert.equal(actual.possible, 1)
  assert.deepEqual(
    actual.rows.map((row) => row.reason),
    ['Default · Offline', 'Default · Offline', 'Could start'],
  )
  assert.equal(forecast(p, accounts, undefined, 0).possible, 1)
  const signedOut = forecast(p, [primary, { ...work, signedIn: false }], undefined, 0)
  assert.deepEqual(
    signedOut.rows.map((row) => row.reason),
    ['Could start', 'Could start', 'Work · Signed out'],
  )
})

test('a changed login holds only that profile even when it still reports signed in', () => {
  const p = project()
  p.tasks.push({ id: 'queued', worker: 'team', status: 'queued', files: 'implicit' })
  const result = forecast(p, [primary, { ...work, accountChanged: true }], undefined, 0)
  assert.equal(result.ahead, 0)
  assert.deepEqual(
    result.rows.map((row) => row.reason),
    ['Could start', 'Could start', 'Work · Sign-in changed'],
  )

  const steps = [stage('implicit')]
  const info = capacityPreview(p, steps, { online: true, signedIn: true, accountChanged: true })
  const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
  const single = firstTurns(queue, steps, info, scope)
  assert.equal(single.possible, 0)
  assert.equal(single.rows[0].reason, 'Sign-in changed')
})

test('a removed or ambiguous account cannot inherit an online host after the pool disappears', () => {
  const p = project()
  for (const accounts of [undefined, [], [primary], [primary, work, work]]) {
    const result = forecast(p, accounts, undefined, 0)
    assert.equal(result.possible, 2)
    assert.equal(result.rows[2].reason, 'Account unavailable')
  }
  assert.deepEqual(
    forecast(p, [work], undefined, 0).rows.map((row) => row.reason),
    ['Account unavailable', 'Account unavailable', 'Could start'],
  )
  assert.equal(forecast(p, [primary, { ...work, signedIn: undefined }], undefined, 0).possible, 2)
  p.demo = true
  assert.equal(forecast(p, [primary], undefined, 0).possible, 3)
})

test('offline queues and connecting agents outside the plan cannot take trial slots or file reservations', () => {
  const p = project()
  const accounts = [{ ...primary, online: false }, work]
  const steps = [stage('team')]
  p.tasks.push({ id: 'queued', worker: 'implicit', status: 'queued', files: 'team' })
  p.messages.push({ id: 'note', to: 'personal', state: 'sent' })
  const actual = forecast(p, accounts, steps)
  assert.equal(actual.ahead, 0)
  assert.equal(actual.possible, 1)
  p.usage.workers[0].active = true
  p.workers[1].run = { key: 'binding', delivery: 'note' }
  assert.equal(forecast(p, accounts, steps).possible, 0)
  const trial = forecast(p, accounts, steps, 2)
  assert.equal(trial.restored, 0)
  assert.equal(trial.possible, 1)
})

test('a queued text task cannot take a trial slot after the previous turn retires its session', () => {
  const p = project()
  const [, analyst, writer] = p.workers
  Object.assign(analyst, { provider: 'claude', accountId: 'text' })
  const text = { ...primary, id: 'text', name: 'Text', provider: 'claude' }
  p.usage.workers[0].active = true
  p.tasks.push({ id: 'second', worker: analyst.id, status: 'queued' })
  p.usage.waits = [{ worker: analyst.id, task: 'second', kind: 'capacity' }]
  const steps = [stage(writer.id)]
  const trial = () => forecast(p, [primary, text, work], steps, 2)
  assert.equal(trial().ahead, 1)
  for (const hold of ['new-worker', 'unverified']) {
    analyst.textAssignmentHold = hold
    assert.equal(trial().ahead, 0)
    assert.equal(trial().possible, 1)
  }

  const reason = (profile) => forecast(p, [primary, profile, work], [stage(analyst.id)]).rows[0].reason
  assert.equal(reason({ ...text, provider: 'codex' }), 'Thread and account do not match')
  assert.equal(reason({ ...text, accountChanged: true }), 'Text · Sign-in changed')
  assert.equal(reason({ ...text, online: false }), 'Text · Offline')

  p.usage.workers[1].active = true
  assert.equal(trial().possible, 0)
  assert.equal(trial().free, 0)
  p.usage.workers[1].active = false
  Object.assign(analyst, { provider: 'codex', accountId: 'default' })
  assert.equal(trial().ahead, 1)
})
