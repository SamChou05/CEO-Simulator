import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentState } from '../server/github/links.mjs'
import { reviewMissionSource, validateMissionSource } from '../server/github/mission-source.mjs'

const github = { repo: 'Example-1/Relay.UI', kind: 'pr', number: 7 }
const source = { github, stepId: 'fix_1' }
const steps = [{ id: 'triage' }, { id: source.stepId }]

test('omitted and explicitly removed mission sources normalize to null', () => {
  assert.equal(validateMissionSource(undefined, steps), null)
  assert.equal(validateMissionSource(null, steps), null)
})

test('a mission source is an immutable copy of only the selected stage and item identity', () => {
  for (const kind of ['issue', 'pr']) {
    const input = { ...source, github: { ...github, kind, body: 'private' }, transcript: 'private' }
    const result = validateMissionSource(input, steps)
    assert.deepEqual(result, { github: { ...github, kind }, stepId: source.stepId })
    assert.ok(Object.isFrozen(result))
    assert.ok(Object.isFrozen(result.github))
    input.github.number = 8
    input.stepId = 'triage'
    assert.equal(result.github.number, 7)
    assert.equal(result.stepId, 'fix_1')
  }
})

test('invalid mission sources cannot silently become unlinked or read accessor fields', () => {
  let accessed = false
  const getter = Object.defineProperty({ ...source }, 'github', {
    get() {
      accessed = true
      return github
    },
  })
  for (const value of [
    false,
    '',
    {},
    Object.assign([], source),
    Object.create(source),
    getter,
    { stepId: source.stepId },
    { ...source, github: null },
    { ...source, github: { ...github, repo: 'owner/../other' } },
    { ...source, github: { ...github, kind: 'pull' } },
    { ...source, github: { ...github, number: 2147483648 } },
  ])
    assert.throws(() => validateMissionSource(value, steps))
  assert.equal(accessed, false)
})

test('the source must name exactly one current stage using a valid mission step ID', () => {
  for (const rows of [undefined, [], [{ id: 'FIX_1' }], [...steps, { id: source.stepId }]])
    assert.throws(() => validateMissionSource(source, rows))
  for (const stepId of [undefined, null, 7, ['fix_1'], '', 'a:b', 'fix 1', 'x'.repeat(81)])
    assert.throws(() => validateMissionSource({ github, stepId }, [{ id: stepId }]))
  const stepId = 'A-'.repeat(40)
  assert.equal(validateMissionSource({ github, stepId }, [{ id: stepId }]).stepId, stepId)
  assert.throws(() => validateMissionSource(source, [...steps, ...Array(49).fill({ id: 'too-many' })]))
})

const task = (id, status, fields = {}) => ({
  id,
  status,
  worker: 'old',
  at: 1,
  title: 'Check ' + id,
  context: 'Private transcript',
  ...fields,
})
const run = (id, fields = {}) => ({
  id,
  goal: 'Run ' + id,
  source,
  steps: [
    { id: source.stepId, task: id + '-fix' },
    { id: 'verify', task: id + '-verify' },
  ],
  ...fields,
})
const review = (tasks, missions, target = source, id = 'project') =>
  reviewMissionSource({ id, tasks, missions, workers: [{ id: 'old', archived: true }] }, target)

test('linked assignments include archived workers, stalled work and legacy markers, with no context copied', () => {
  const marker = 'GitHub pull request #7 · Open\nhttps://github.com/example-1/relay.ui/pull/7'
  const tasks = [
    task('legacy', 'failed', { context: marker }),
    task('current', 'interrupted', { github, at: 2 }),
    task('removed', 'working', { github: null, context: marker }),
    task('finished', 'completed', { github }),
    task('cancelled', 'cancelled', { github }),
    task('other', 'waiting', { github: { ...github, kind: 'issue' }, context: marker }),
  ]
  const state = review(Object.freeze(tasks))
  assert.deepEqual(state.unfinished, [
    { id: 'current', worker: 'old', title: 'Check current', status: 'interrupted' },
    { id: 'legacy', worker: 'old', title: 'Check legacy', status: 'failed' },
  ])
  assert.doesNotMatch(JSON.stringify(state), /Private transcript|github\.com/)
  assert.notEqual(state.scope, review(tasks.slice(1)).scope)
  assert.notEqual(state.scope, review([{ ...tasks[0], worker: 'new' }, ...tasks.slice(1)]).scope)
})

test('a completed or unlinked source stage does not hide unfinished stages of a linked mission', () => {
  const missions = [run('one')]
  for (const status of ['queued', 'working', 'waiting', 'blocked', 'failed', 'interrupted']) {
    const tasks = [task('one-fix', 'completed', { github: null }), task('one-verify', status)]
    const { unfinished, activeMissions, staleMissions, scope } = review(tasks, missions)
    assert.deepEqual(unfinished, [])
    assert.deepEqual(activeMissions, [{ id: 'one', goal: 'Run one', unfinished: 1, unavailable: 0 }])
    assert.deepEqual(staleMissions, [])
    assert.notEqual(scope, review([], []).scope)
  }
  const done = [task('one-fix', 'completed', { github }), task('one-verify', 'cancelled')]
  assert.deepEqual(review(done, missions), review([], []))
})

test('task-only links require a recorded stage and cannot override an explicit mission link', () => {
  const tasks = [task('one-fix', 'completed', { github }), task('one-verify', 'blocked')]
  const old = run('one', { source: undefined })
  assert.equal(review(tasks, [old]).activeMissions.length, 1)
  const mismatched = [{ ...tasks[0], mission: 'elsewhere' }, tasks[1]]
  assert.deepEqual(review(mismatched, [old]), review([], []))
  assert.deepEqual(review(tasks, [{ ...old, source: null }]), review([], []))
  for (const change of [{ repo: 'fork/Relay.UI' }, { kind: 'issue' }, { number: 8 }]) {
    const other = { ...source, github: { ...github, ...change } }
    assert.deepEqual(review(tasks, [run('one', { source: other })]), review([], []))
    assert.deepEqual(review([], [run('one')], other), review([], [], other))
  }
  assert.deepEqual(review(tasks, [run('elsewhere', { source: undefined })]), review([], []))
})

test('unavailable stage records do not prove completion or live work', () => {
  const missions = [run('one')]
  const done = task('one-fix', 'completed', { github })
  const stale = review([done], missions)
  assert.deepEqual(stale.activeMissions, [])
  assert.deepEqual(stale.staleMissions, [{ id: 'one', goal: 'Run one', unfinished: 0, unavailable: 1 }])
  assert.notEqual(stale.scope, review([], []).scope)
  for (const foreign of [{ mission: 'another' }, { step: 'unrelated' }]) {
    assert.deepEqual(review([done, task('one-verify', 'working', foreign)], missions), stale)
  }
  const active = review([task('one-verify', 'working')], missions)
  assert.deepEqual(active.activeMissions, [{ id: 'one', goal: 'Run one', unfinished: 1, unavailable: 1 }])
  assert.deepEqual(active.staleMissions, [])
  assert.notEqual(active.scope, stale.scope)
  const missing = review([], [run('one', { steps: [] })])
  assert.equal(missing.staleMissions.length, 1)
  assert.notEqual(missing.scope, stale.scope)
})

test('a missing source stage stays visible when the remaining stages are terminal', () => {
  const mission = run('one')
  const partial = { ...mission, steps: mission.steps.slice(1) }
  const finished = task('one-verify', 'completed')
  const result = review([finished], [partial])
  assert.deepEqual(result.activeMissions, [])
  assert.deepEqual(result.staleMissions, [{ id: 'one', goal: 'Run one', unfinished: 0, unavailable: 1 }])
  assert.notEqual(result.scope, review([], []).scope)
  assert.notEqual(result.scope, review([finished], [mission]).scope)
  const nextDraft = { ...source, stepId: 'fresh' }
  assert.deepEqual(
    review([finished, task('one-fix', 'completed')], [mission], nextDraft),
    review([], [], nextDraft),
  )
})

test('review tokens distinguish projects, forks, item kinds, numbers and the chosen destination', () => {
  const { scope } = review([], [])
  assert.equal(typeof scope, 'string')
  assert.notEqual(scope, review([], [], source, 'other').scope)
  assert.notEqual(scope, review([], [], { ...source, stepId: 'triage' }).scope)
  for (const change of [{ repo: 'fork/Relay.UI' }, { kind: 'issue' }, { number: 8 }])
    assert.notEqual(scope, review([], [], { ...source, github: { ...github, ...change } }).scope)
  assert.throws(() => review([], [], { ...source, github: null }))
  assert.throws(() => review([], [], source, ''))
})

test('two tabs agree across reorder and progress, then invalidate a review on a new launch, reassignment or replacement', () => {
  const before = review([], []).scope
  const tasks = [
    task('one-fix', 'completed', { github }),
    task('one-verify', 'waiting'),
    task('two-fix', 'queued', { github }),
    task('two-verify', 'failed'),
  ]
  const missions = [run('one'), run('two')]
  const original = structuredClone({ tasks, missions })
  const { scope } = review(tasks, missions)
  assert.notEqual(scope, before)
  const elsewhere = review(
    tasks.toReversed().map((t) => ({
      ...t,
      title: 'Changed',
      at: 123,
      status: t.status === 'waiting' ? 'working' : t.status,
    })),
    missions.toReversed().map((m) => ({ ...m, goal: 'Edited', steps: m.steps.toReversed() })),
    { ...source, github: { ...github, repo: 'EXAMPLE-1/relay.ui' } },
  )
  assert.equal(elsewhere.scope, scope)
  assert.doesNotMatch(scope, /Edited|Check |Run |Private transcript/)
  for (const change of [{ worker: 'new' }, { status: 'completed' }, { status: 'cancelled' }]) {
    const next = tasks.with(1, { ...tasks[1], ...change })
    assert.notEqual(review(next, missions).scope, scope)
  }
  const replacement = { ...missions[0], steps: [missions[0].steps[0], { id: 'verify', task: 'replacement' }] }
  assert.notEqual(
    review(tasks.with(1, { ...tasks[1], id: 'replacement' }), [replacement, missions[1]]).scope,
    scope,
  )
  assert.notEqual(review(tasks, [{ ...missions[0], id: 'new' }, missions[1]]).scope, scope)
  assert.deepEqual({ tasks, missions }, original)
})

test('linked run history retains only matching stages and leaves active assignment guards unchanged', () => {
  const sourceTask = task('one-fix', 'completed', { github })
  const verify = task('one-verify', 'completed', { mission: 'one', step: 'verify', github: null })
  const tasks = [sourceTask, verify]
  const direct = assignmentState({ id: 'project', tasks }, github)
  const linked = (mission, stage = verify) =>
    assignmentState({ id: 'project', tasks: [sourceTask, stage], missions: [mission] }, github)
  for (const mission of [run('one'), run('one', { source: undefined })]) {
    const history = linked(mission)
    assert.deepEqual(history.relatedRuns.get('one'), { assignments: tasks, unavailable: 0 })
    assert.deepEqual(history.tasks, [sourceTask])
    assert.equal(history.scope, direct.scope)
    assert.equal(history.stages.size, 0)
    assert.deepEqual(history.runs, [])
    for (const mismatch of [{ mission: 'other' }, { step: 'another' }]) {
      const missing = linked(mission, { ...verify, ...mismatch })
      assert.deepEqual(missing.relatedRuns.get('one'), { assignments: [sourceTask], unavailable: 1 })
      assert.notEqual(missing.scope, direct.scope)
    }
  }
  for (const change of [{ repo: 'fork/Relay.UI' }, { kind: 'issue' }, { number: 8 }]) {
    const other = { ...source, github: { ...github, ...change } }
    assert.equal(linked(run('one', { source: other })).relatedRuns.size, 0)
  }
  assert.equal(linked(run('one', { source: null })).relatedRuns.size, 0)
})
