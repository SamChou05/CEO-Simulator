import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { capacityPreview } from '../src/missions/capacityPreview.mjs'
import { firstTurns, forecastInputs, launchProject } from '../src/missions/firstTurns.mjs'
import { scopePreview } from '../src/missions/scopePreview.mjs'

test('unrelated decision changes leave a mission owner available but cannot hide a pending review', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Release', '/fixture', 'main')
  seed.paused = true
  seed.workers = ['A', 'B'].map((id) => ({ id, name: id, role: 'Developer', chat: [] }))
  const pin = { id: 'policy', revision: 1 }
  seed.notes.push({ ...pin, decision: true, text: 'Original', at: 1 })
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, args) {
      if (method !== 'turn/start') return {}
      starts.push(args.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async (_, w) => {
    w.codex = w.id
  }
  const act = async (type, fields) => {
    await c.action({ type, key: id(), project: seed.id, ...fields })
    await flush()
  }
  const [p] = c.projects
  for (const worker of ['A', 'B'])
    await act('task', { worker, title: 'Prior ' + worker, decisionRefs: [pin] })
  await act('note', { id: pin.id, expectedRevision: 1, text: 'Revised' })
  await act('task', { worker: 'B', title: 'Earlier result', review: true })
  await act('pause', { paused: false })
  const reviewer = p.workers[1]
  reviewer.run.output = 'Ready to review'
  await c.finish(p, reviewer, { id: reviewer.run.turn, status: 'completed' })
  await flush()
  assert.deepEqual(starts, ['B'])

  const snapshot = c.snapshot()
  const project = snapshot.projects[0]
  assert.equal(project.issues.filter((i) => i.kind === 'decision change').length, 2)
  const steps = ['A', 'B'].map((worker) => ({
    id: worker,
    worker,
    title: 'New ' + worker,
    deps: [],
    codeDeps: [],
    files: '',
  }))
  const info = capacityPreview(project, steps, snapshot)
  const { queue, scope } = forecastInputs(project, steps, scopePreview(project, steps))
  const forecast = firstTurns(queue, steps, info, scope)
  assert.equal(info.owners[0].issue, undefined)
  assert.equal(info.owners[1].issue?.kind, 'review')
  assert.equal(forecast.possible, 1)
  assert.deepEqual(
    forecast.rows.map((row) => row.state),
    ['possible', 'wait'],
  )
  await act('launchMission', { missionId: 'release', goal: 'Ship', steps })
  assert.deepEqual(starts, ['B', 'A'])
  assert.equal(p.tasks.filter((t) => t.title.startsWith('Prior ') && t.status === 'waiting').length, 2)
})

test('a proposal frees only its own review for the estimate and leaves the snapshot unchanged', () => {
  const project = makeProject('Release', '/fixture', 'main')
  project.workers = [{ id: 'lead' }, { id: 'other' }]
  project.tasks = [
    { id: 'plan', worker: 'lead', status: 'blocked', planOnly: true, proposal: { id: 'draft' } },
  ]
  project.issues = [
    { id: 'review', kind: 'review', task: 'plan', worker: 'lead', proposalId: 'draft' },
    { id: 'remaining', kind: 'permission', worker: 'other' },
  ]
  const before = structuredClone(project)
  const stages = project.workers.map(({ id }) => ({ worker: id, deps: [] }))
  const info = (proposal) =>
    capacityPreview(launchProject(project, { task: 'plan', id: proposal }), stages).owners
  assert.ok(info('different')[0].busy)
  const [lead, other] = info('draft')
  assert.equal(lead.busy, false)
  assert.equal(lead.issue, undefined)
  assert.equal(other.issue.id, 'remaining')
  assert.deepEqual(project, before)
})
