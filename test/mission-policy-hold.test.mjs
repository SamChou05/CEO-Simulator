import assert from 'node:assert/strict'
import test from 'node:test'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { firstTurns, forecastInputs } from '../src/missions/firstTurns.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'

const reason = 'No compatible reasoning effort for this model.'
const online = { online: true, signedIn: true }
const account = { ...online, id: 'work', name: 'Studio' }
const pooled = { ...online, accounts: [{ ...online, id: 'default', name: 'Default' }, account] }
const stage = (worker) => ({ id: worker, worker, title: worker, files: 'app', deps: [], codeDeps: [] })

function fixture(accountId) {
  const workers = [{ id: 'held', accountId, effortHold: reason }, { id: 'ready' }]
  return {
    workers,
    cwd: '/fixture',
    effortPolicy: 'medium',
    tasks: [],
    messages: [],
    issues: [],
    usage: { limits: { concurrent: 1 }, workers: workers.map(({ id }) => ({ worker: id, active: false })) },
  }
}

function preview(p, snapshot, steps, limit) {
  const info = capacityPreview(p, steps, snapshot)
  const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
  return { info, ...firstTurns(queue, steps, info, scope, limit) }
}

test('a projected effort hold is independent of the connection and reserves neither a slot nor files', () => {
  const steps = [stage('held'), stage('ready')]
  for (const snapshot of [online, pooled]) {
    const p = fixture(snapshot.accounts && 'work')
    for (const limit of [1, 2, 0]) {
      const { info, rows, possible } = preview(p, snapshot, steps, limit)
      assert.equal(info.accountHolds.size, 0)
      assert.equal(possible, 1)
      assert.equal(rows[0].state, 'wait')
      assert.ok(rows[0].reason.includes(reason))
      assert.equal(rows[1].state, 'possible')
    }
    delete p.workers[0].effortHold
    assert.equal(preview(p, snapshot, steps).rows[0].state, 'possible')
  }
})

test('an effort hold outside the plan excludes older work and displaced binds from trial reservations', () => {
  const p = fixture('work')
  const steps = [stage('ready')]
  p.tasks.push({ id: 'old', status: 'queued', worker: 'held', files: 'app' })
  const queued = preview(p, pooled, steps)
  assert.equal(queued.ahead, 0)
  assert.equal(queued.possible, 1)
  p.messages.push({ id: 'note', to: 'held', state: 'sent' })
  assert.equal(preview(p, pooled, steps).possible, 1)
  p.workers[0].run = { key: 'bind', delivery: 'note' }
  p.workers.push({ id: 'busy' })
  p.usage.workers.push({ worker: 'busy', active: true })
  const raised = preview(p, pooled, steps, 2)
  assert.equal(raised.restored, 0)
  assert.equal(raised.possible, 1)
})

test('the existing turn keeps its slot and checkout scope during a policy hold', () => {
  const p = fixture()
  p.workers[0].run = { task: 'live', turn: 'turn' }
  p.usage.workers[0].active = true
  p.tasks.push({ id: 'live', status: 'working', worker: 'held', files: 'app' })
  const steps = [stage('ready')]
  const trial = preview(p, online, steps, 2)
  assert.equal(trial.free, 1)
  assert.equal(trial.possible, 0)
  assert.match(trial.rows[0].reason, /Files in use/)
  p.activityStale = true
  assert.equal(preview(p, online, steps).possible, undefined)
})
