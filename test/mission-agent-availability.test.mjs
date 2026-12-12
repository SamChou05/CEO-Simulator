import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { firstTurns, forecastInputs } from '../src/missions/firstTurns.mjs'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'

const {
  outputFiles: [file],
} = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    contents: `
    export {agentAvailability} from './src/missions/agentAvailability'
    export {accountAdvice} from './src/missions/compareAccounts'
  `,
  },
  bundle: true,
  format: 'esm',
  write: false,
  minify: true,
})
const { agentAvailability, accountAdvice } = await import(
  'data:text/javascript;base64,' + Buffer.from(file.contents).toString('base64')
)
const order = [
  { id: 'work', name: 'Studio' },
  { id: 'default', name: 'Default' },
]
const catalog = { online: true, signedIn: true, models: [{ id: 'Alpha', efforts: ['medium', 'high'] }] }
const owners = () => [
  { id: 'Ada', name: 'Ada', role: 'Dev', chat: [] },
  { id: 'Ben', name: 'Ben', role: 'Dev', chat: [], accountId: 'work' },
]

test('an approved profile remains first even when its only agent cannot take a stage', async (t) => {
  for (const paused of [true, false])
    for (const selected of ['Ada', 'Ben']) {
      const db = new Store(':memory:')
      t.after(() => db.close())
      const starts = []
      const project = makeProject('QA', '/fixture', 'main')
      project.workers = owners()
      project.workers[1].queuePaused = paused
      project.effortPolicy = 'medium'
      db.save(project)
      const pool = new CodexPool(
        order.map((a) => ({
          ...a,
          client: Object.assign(new EventEmitter(), {
            ...catalog,
            accountDefault: 'Alpha',
            async rpc(method) {
              if (method === 'thread/start') return { thread: { id: 'same', status: { type: 'idle' } } }
              if (method === 'turn/start') {
                starts.push(a.name)
                return { turn: { id: id() } }
              }
              throw Error(method)
            },
          }),
        })),
      )
      const c = new Coordinator(db, pool, undefined, { observeCheckout: () => ({ dirty: false }) })
      // Skip the filesystem checkout, preserving real account-scoped thread IDs.
      c.bind = async (_p, w) => {
        w.codex = (await c.transport(w).rpc('thread/start', {})).thread.id
      }
      const act = async (type, fields) => {
        await c.action({ type, project: project.id, key: id(), ...fields })
        await flush()
      }
      await act('accountRecommendations', { order, expectedRevision: 0 })
      await act('usageLimits', { concurrent: paused ? 1 : 2, turns: 0, peer: 0 })
      if (!paused) await act('task', { worker: 'Ben', title: 'Existing work', files: 'other.js' })
      starts.length = 0
      const s = c.snapshot(),
        p = s.projects[0],
        w = p.workers.find((w) => w.id === selected)
      const steps = [
        { id: 'test', worker: selected, title: 'Test', files: 'test.js', deps: [], codeDeps: [] },
      ]
      const info = capacityPreview(p, steps, s)
      const { queue, scope } = forecastInputs(p, steps, scopePreview(p, steps))
      const estimate = firstTurns(queue, steps, info, scope)
      const { first, checks } = accountAdvice(p, w, s, Date.now())
      const { primary, alternative } = agentAvailability(p, s, w, checks)
      const reason = paused ? 'Agent queue paused' : 'Owner busy'
      assert.equal(first.name, 'Studio')
      assert.equal(info.free, 1)
      assert.deepEqual(primary, { id: 'Ben', name: 'Ben', reason })
      assert.deepEqual(alternative, { agent: 'Ada', account: 'Default' })
      assert.equal(estimate.rows[0].reason, selected === 'Ada' ? 'Could start' : reason)
      await act('launchMission', { missionId: 'release', goal: 'Review', steps })
      assert.deepEqual(starts, selected === 'Ada' ? ['Default'] : [])
      assert.equal(c.snapshot().projects[0].tasks.find((t) => t.title === 'Test').worker, selected)
    }
})

function fixture() {
  const workers = owners().map((w) => ({ ...w, nextSettings: { model: 'Alpha', effort: 'medium' } }))
  const p = {
    id: 'project',
    workers,
    cwd: '/fixture',
    effortPolicy: 'medium',
    issues: [],
    tasks: [],
    messages: [],
    usage: {
      limits: { concurrent: 2 },
      workers: workers.map((w) => ({ worker: w.id, active: false })),
      waits: [],
    },
  }
  const s = {
    ...catalog,
    defaultModel: 'Alpha',
    projects: [p],
    accounts: order.map((a) => ({ ...a, ...catalog, defaultModel: 'Alpha' })),
  }
  const check = (checks = order.map((a) => ({ ...a, match: true }))) =>
    agentAvailability(p, s, workers[0], checks)
  return { p, s, check }
}

test('existing holds, messages, checkout checks and uncertain evidence never become idle alternatives', () => {
  const { p, s, check } = fixture()
  const [ada, ben] = p.workers
  ben.queuePaused = true
  const blocked = () => check().alternative === undefined
  p.usage.waits = [{ worker: 'Ada', kind: 'turns' }]
  assert.ok(blocked())
  p.usage.waits = []
  p.issues = [{ worker: 'Ada', kind: 'permission' }]
  assert.ok(blocked())
  p.issues = []
  p.messages = [{ to: 'Ada', state: 'sent', kind: 'message' }]
  assert.ok(blocked())
  p.messages[0].defer = true
  assert.equal(check().alternative.agent, 'Ada')
  s.projects.push({ id: 'other', tasks: [{ checkRuns: [{ status: 'running', cwd: p.cwd }] }] })
  assert.ok(blocked())
  s.projects.pop()
  s.workspaceCapacity = { limit: 1, occupied: 1, connecting: 0, revision: 1 }
  assert.ok(blocked())
  s.workspaceCapacity.occupied = 0
  ada.effortHold = 'Model held'
  assert.ok(blocked())
  delete ada.effortHold
  delete ada.nextSettings
  assert.ok(blocked())
  ada.nextSettings = ben.nextSettings
  p.usage.workers.pop()
  assert.ok(blocked())
})

test('only approved, matching role, model and effort queues count', () => {
  const { p, check } = fixture()
  const [, ben] = p.workers
  ben.queuePaused = true
  const excluded = order.map((a) => ({ ...a, match: a.id === 'work' }))
  assert.equal(check(excluded).alternative, undefined)
  assert.equal(check(excluded).matches.has('default'), false)
  for (const overrides of [{ lead: true }, { archived: true }, { model: 'Beta' }, { effort: 'high' }]) {
    p.workers[1] = { ...ben, ...overrides }
    assert.equal(check().primary, undefined)
    assert.equal(check().alternative.agent, 'Ada')
  }
  p.workers[1] = ben
  p.workers.push({ ...ben, id: 'Cam', name: 'Cam', queuePaused: false })
  p.usage.workers.push({ worker: 'Cam', active: false })
  assert.equal(check().primary.name, 'Cam')
  assert.equal(check().alternative, undefined)
  assert.equal(check().matches.get('work').length, 2)
})
