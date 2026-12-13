import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src/missions', import.meta.url)),
    contents: "export { compareMissions } from './compareMissions'; export { instantiate } from './plan'",
  },
  format: 'esm',
  bundle: true,
  write: false,
})
const { compareMissions, instantiate } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)
const ref = (p, mission) => ({ project: p.id, mission })
const compare = (p) => compareMissions(p, ref(p, 'current'), ref(p, 'other'))

test('two launches of the same saved workflow use fresh IDs and retain exact stage links after restart', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Review', '/fixture', 'main')
  project.paused = true
  project.workers = ['ari', 'bo'].map((id) => ({ id, name: id, role: 'Engineer', chat: [] }))
  db.save(project)
  const c = new Coordinator(db, new EventEmitter())
  const stage = (id, deps = []) => ({
    id,
    worker: 'ari',
    title: id,
    files: id,
    context: 'scope',
    expected: 'verify',
    deps,
    codeDeps: deps,
    review: false,
  })
  const template = { goal: 'Deploy', steps: [stage('Publish', ['Build']), stage('Build')] }
  for (const missionId of ['other', 'current']) {
    const plan = instantiate(template)
    if (missionId === 'current') {
      plan.steps.reverse()
      plan.steps[0].worker = 'bo'
    }
    await c.action({ type: 'launchMission', project: project.id, key: id(), ...plan, missionId })
  }
  const [p] = new Coordinator(db, new EventEmitter()).snapshot().projects
  const copy = structuredClone(p)
  const [current, other] = p.missions
  assert.ok(current.steps.every((s) => other.steps.every((o) => s.id !== o.id)))
  const result = compare(p)
  assert.equal(result.pairs.length, 2)
  const [build, publish] = result.pairs
  assert.equal(build.current.id, current.steps[0].task)
  assert.equal(build.other.id, other.steps[1].task)
  assert.equal(build.other.number, 2)
  assert.deepEqual(build.changes, ['Owner changed'])
  assert.deepEqual(publish.changes, [])
  assert.deepEqual(p, copy)
})

function fixture() {
  const tasks = []
  const missions = ['current', 'other'].map((mission) => {
    const steps = ['Build', 'Test', 'Ship'].map((id, index) => {
      const task = mission + id
      const deps = index ? [mission + 'Build'] : []
      tasks.push({
        id: task,
        step: id,
        mission,
        worker: 'worker',
        status: 'completed',
        title: id,
        context: 'secret',
        expected: 'done',
        files: 'src',
        result: 'same',
        deps,
        codeDeps: [...deps],
      })
      return { id, task }
    })
    return { id: mission, steps, goal: 'Release', at: 1 }
  })
  return { id: 'repo', tasks, missions, workers: [{ id: 'worker', name: 'Sam' }], issues: [], messages: [] }
}

test('identical IDs and labels never override changed goals, graphs, stage definitions or ambiguous titles', () => {
  for (const change of [
    (p) => (p.missions[1].goal = 'Another'),
    (p) => (p.tasks[0].context = 'different work'),
    (p) => (p.tasks[1].files = 'other'),
    (p) => (p.tasks[1].expected = 'other'),
    (p) => (p.tasks[1].review = true),
    (p) => (p.tasks[1].evidence = { kind: 'reply', text: 'edited' }),
    (p) => (p.tasks[1].delegation = { mode: 'off' }),
    (p) => (p.tasks[1].decisionRefs = [{ id: 'r', revision: 1 }]),
    (p) => (p.tasks[1].github = null),
    (p) => (p.tasks[1].codeDeps = []),
    (p) => (p.tasks[1].deps = p.tasks[1].codeDeps = ['currentShip']),
    (p) => p.tasks[1].deps.push('external'),
    (p) => (p.tasks[0].deps = ['currentShip']),
    (p) => (p.tasks[4].title = p.tasks[1].title = 'Build'),
    (p) => (p.tasks[4].title = p.tasks[1].title = '  bUiLd  '),
    (p) => (p.tasks[4].title = p.tasks[1].title = 'Build\u200b'),
    (p) => (p.tasks[4].title = p.tasks[1].title = ''),
  ]) {
    const p = fixture()
    change(p)
    const data = compare(p)
    assert.equal(data.pairs, undefined, String(change))
    assert.equal(data.current.rows.length, 3)
    assert.equal(data.other.rows.length, 3)
  }
})

test('source project, mission, task and step references must all resolve uniquely', () => {
  const p = fixture()
  const here = ref(p, 'current')
  assert.equal(compareMissions(p, here, here), undefined)
  assert.equal(compareMissions(p, here, { project: 'foreign', mission: 'other' }), undefined)
  assert.equal(compareMissions(p, { ...here, project: 'foreign' }, ref(p, 'other')), undefined)
  p.missions.push(structuredClone(p.missions[1]))
  assert.equal(compare(p), undefined)
  for (const change of [
    (p) => p.tasks.shift(),
    (p) => p.tasks.push({ ...p.tasks[0] }),
    (p) => (p.missions[0].steps[1].id = 'Build'),
    (p) => (p.missions[0].steps[1].task = 'currentBuild'),
    (p) => (p.tasks[0].step = 'foreign'),
    (p) => (p.tasks[0].mission = 'other'),
    (p) => (p.tasks[0].parent = 'otherBuild'),
    (p) => p.missions.push({ id: 'extra', steps: [{ id: 'x', task: 'currentBuild' }] }),
  ]) {
    const p = fixture()
    change(p)
    const data = compare(p)
    assert.equal(data.pairs, undefined)
    assert.equal(data.current, undefined, String(change))
    assert.equal(data.other.rows.length, 3)
  }
})

test('matching GitHub origins require the recorded item and the exact referenced stage', () => {
  const p = fixture()
  const issue = { repo: 'owner/repo', kind: 'issue', number: 12 }
  for (const m of p.missions) {
    m.source = { github: { ...issue }, stepId: 'Build' }
    p.tasks.find((t) => t.id === m.steps[0].task).github = m.source.github
  }
  assert.equal(compare(p).pairs.length, 3)
  p.missions[1].source.github.repo = 'another/repo'
  assert.equal(compare(p).pairs, undefined)
  p.missions[1].source.github.repo = issue.repo
  p.missions[1].source.stepId = 'Ship'
  assert.equal(compare(p).pairs, undefined)
  p.missions[1].source.stepId = 'Build'
  p.tasks[3].github = null
  assert.equal(compare(p).pairs, undefined)
})

test('live decisions are unique even across dependents, historical check outcomes are separate', () => {
  const p = fixture()
  p.tasks[0].status = 'blocked'
  p.tasks[1].status = p.tasks[2].status = 'waiting'
  p.issues = [
    { id: 'approval', worker: 'worker', task: 'currentBuild', kind: 'permission', title: 'Review request' },
  ]
  p.tasks[0].checkRuns = [{ id: 'latest', status: 'failed', worker: 'worker' }]
  p.tasks[3].checkRuns = [{ id: 'earlier', status: 'passed', worker: 'former' }]
  const result = compare(p)
  assert.equal(result.current.items.length, 1)
  assert.deepEqual(result.current.items[0].stages, [1, 2, 3])
  assert.deepEqual(result.current.items[0].panel, { kind: 'issue', id: 'approval' })
  assert.equal(result.other.items.length, 0)
  const pair = result.pairs[0]
  assert.deepEqual(pair.changes, ['Blockers differ', 'Checks differ', 'Status differs'])
  assert.equal(pair.current.check.id, 'latest')
  assert.equal(pair.current.check.failed, true)
  assert.match(pair.other.check.label, /previous owner/)
  p.issues[0].closed = 'Reviewed'
  p.tasks[0].status = 'completed'
  p.tasks[0].result = 'Different answer'
  p.tasks[2].status = 'cancelled'
  p.tasks[0].checkRuns.push({ id: 'new', worker: 'worker', status: 'passed' })
  const updated = compare(p)
  assert.equal(updated.current.items.length, 0)
  assert.equal(updated.current.cancelled, 1)
  assert.equal(updated.pairs[0].current.check.failed, false)
  assert.ok(updated.pairs[0].changes.includes('Result text differs'))
  assert.doesNotMatch(JSON.stringify(updated.pairs), /Different answer|secret/)
})

test('only unambiguous acknowledged direct stage turns count, never charges, children or deliveries', () => {
  const p = fixture()
  p.tasks[0].attempts = [{ id: 'a', turn: 'confirmed' }, { id: 'unconfirmed' }]
  p.tasks[1].attempts = [{ id: 'b', turn: 'second' }]
  p.tasks.push({
    id: 'child',
    parent: 'currentBuild',
    status: 'completed',
    attempts: [{ id: 'c', turn: 'child' }],
  })
  p.messages = [{ id: 'm', task: 'currentBuild', attempts: [{ id: 'd', turn: 'peer' }] }]
  p.usage = { roots: [{ root: 'task:currentBuild', total: 9 }] }
  assert.equal(compare(p).current.turns, 2)
  assert.equal(compare(p).other.turns, undefined)
  assert.equal(compare({ ...p, demo: true }).current.turns, undefined)
  p.messages[0].attempts[0].turn = 'confirmed'
  assert.equal(compare(p).current.turns, undefined)
  p.messages[0].attempts = [{ id: 'b', turn: 'other' }]
  assert.equal(compare(p).current.turns, undefined)
})

test('check requirements and prior evidence are distinct even for the same historical outcome', () => {
  const p = fixture()
  const check = { name: 'Tests', worker: 'worker', source: 'relay.json', status: 'passed', generation: 'old' }
  p.tasks[0].checkRuns = [{ ...check, id: 'current-test' }]
  p.tasks[3].checkRuns = [{ ...check, id: 'other-test' }]
  const pair = () => compare(p).pairs[0]
  assert.deepEqual(pair().changes, [])
  p.tasks[0].requireCheck = true
  p.tasks[0].checkGeneration = 'new'
  assert.match(pair().current.check.label, /previous requirement/)
  assert.deepEqual(pair().changes, ['Checks differ'])
  assert.equal(compare(p).current.items.length, 0)
  p.tasks[0].requireCheck = false
  delete p.tasks[0].checkGeneration
  p.tasks[0].checkRuns[0].name = 'Lint'
  assert.deepEqual(pair().changes, ['Checks differ'])
  p.tasks[0].checkRuns.push({ ...check, id: 'current-test', status: 'failed' })
  assert.equal(pair().current.check.id, undefined, 'ambiguous IDs cannot deep-link to a check')
})

test('same-name owners remain distinct and placeholder text is not treated as a result', () => {
  const p = fixture()
  p.workers.push({ id: 'replacement', name: 'Sam' })
  p.tasks[0].worker = 'replacement'
  p.tasks[0].result = 'Turn completed.'
  const { current, other, changes } = compare(p).pairs[0]
  assert.notEqual(current.owner, other.owner)
  assert.deepEqual(changes, ['Owner changed', 'Result only in other run'])
  delete p.tasks[3].result
  assert.deepEqual(compare(p).pairs[0].changes, ['Owner changed'])
  assert.doesNotMatch(JSON.stringify(compare(p)), /secret|Turn completed\./)
})

test('two distinct open requests of one kind still differ from one request of that kind', () => {
  const p = fixture()
  for (const task of p.tasks) task.status = task.title === 'Build' ? 'blocked' : 'waiting'
  p.issues = ['current', 'current', 'other'].map((run, i) => ({
    id: 'permission-' + i,
    worker: 'worker',
    kind: 'permission',
    task: run + 'Build',
    title: 'Permission requested',
  }))
  const comparison = compare(p)
  assert.equal(comparison.current.items.length, 2)
  assert.equal(comparison.other.items.length, 1)
  assert.deepEqual(comparison.pairs[0].changes, ['Blockers differ'])
  p.issues[0].closed = 'Reviewed'
  assert.deepEqual(
    compare(p).pairs[0].changes,
    [],
    'unrelated request IDs are not compared as stage definitions',
  )
})

function sharedTurn() {
  const p = fixture()
  p.workers.push({ id: 'peer', name: 'Sam', accountId: 'studio' })
  p.tasks[0].attempts = [{ id: 'first', worker: 'worker', turn: 'native' }]
  // This task has since changed hands. Use the worker recorded on the attempt.
  p.tasks[3].attempts = [{ id: 'second', worker: 'peer', accountId: 'studio', turn: 'native' }]
  return p
}

test('native turn IDs can repeat across verified accounts, including historical and message attempts', () => {
  const p = sharedTurn()
  const turns = () => {
    const { current, other } = compare(p)
    return [current.turns, other.turns]
  }
  assert.deepEqual(turns(), [1, 1])
  p.tasks[0].attempts[0].accountId = 'default'
  p.workers.push({ id: 'third', name: 'Sam', accountId: 'qa' })
  p.messages.push({
    id: 'msg',
    to: 'third',
    attempts: [{ id: 'delivery', worker: 'third', accountId: 'qa', turn: 'native' }],
  })
  assert.deepEqual(turns(), [1, 1])
  p.tasks[0].attempts.push(p.tasks[3].attempts.pop())
  assert.deepEqual(turns(), [2, undefined])
  delete p.messages[0].attempts[0].worker
  assert.deepEqual(turns(), [undefined, undefined])
  p.tasks[3].attempts.push({ id: 'legacy', turn: 'unrelated' })
  assert.deepEqual(turns(), [undefined, 1])
})

test('both sides of a native turn collision need distinct accounts, unique Relay IDs and verified workers', () => {
  for (const change of [
    (p, a) => delete a.worker,
    (p, a, b) => (b.worker = 'unknown'),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p, a, b) => delete b.accountId,
    (p, a) => (a.accountId = 'other'),
    (p, a, b) => (p.workers[1].accountId = b.accountId = 'default'),
    (p, a, b) => (p.workers[1].accountId = b.accountId = null),
    (p, a, b) => (p.workers[1].accountId = b.accountId = 'bad/account'),
    (p, a, b) => (p.workers[1].id = b.worker = 'bad worker'),
    (p, a, b) => (a.turn = b.turn = 'bad turn'),
    (p, a, b) => (b.id = 'bad attempt'),
    (p, a, b) => (b.id = a.id),
    (p, a, b) => p.messages.push({ id: 'm', attempts: [{ id: b.id, turn: 'another' }] }),
  ]) {
    const p = sharedTurn()
    change(p, p.tasks[0].attempts[0], p.tasks[3].attempts[0])
    const { current, other } = compare(p)
    assert.deepEqual([current.turns, other.turns], [undefined, undefined], String(change))
  }
})
