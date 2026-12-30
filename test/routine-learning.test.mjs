import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { changeLearning, learningState } from '../server/routine-learning.mjs'
import { routineStore } from '../server/routine-store.mjs'
import { Store } from '../server/store.mjs'

const routine = {
  name: 'Weekly report',
  instructions: 'Summarize this week’s progress and list next steps.',
  fields: ['Progress', 'Next steps'],
}

function makeRoutine(db, name = routine.name) {
  const space = `custom-${randomUUID()}`
  routineStore(db, { action: 'create', space, routine: { ...routine, name } })
  return space
}

function database(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  return store.db
}

const entry = (overrides = {}) => ({
  id: randomUUID(),
  title: 'Private customer report title',
  inputs: ['Private customer figures', 'Private customer next steps'],
  output: 'Private saved report output',
  ...overrides,
})
const save = (db, space, entry, revision = 1) => routineStore(db, { action: 'save', space, revision, entry })
const reportHistory = (db, space) => routineStore(db, { action: 'inspect', space }).entries
const remove = (db, space, id) => routineStore(db, { action: 'remove', space, id })
const setLearning = (db, space, enabled) => changeLearning(db, space, { action: 'learning', enabled })
const forget = (db, space, id) => changeLearning(db, space, { action: 'forget', id })
const correct = (db, space, id, correction) =>
  changeLearning(db, space, {
    action: 'correct',
    id,
    correction,
    expected: learningState(db, space).observations.find((row) => row.id === id)?.correction ?? '',
  })
const observation = ({ id, title, revision, createdAt }, correction = '') => ({
  id,
  revision,
  createdAt,
  title,
  correction,
})

test('learns only new complete reports saved while opted in', (t) => {
  const db = database(t)
  const space = makeRoutine(db)
  const beforeOptIn = entry()
  const original = save(db, space, beforeOptIn)
  assert.deepEqual(learningState(db, space), { enabled: false, observations: [] })
  assert.deepEqual(setLearning(db, space, true), { enabled: true, observations: [] })
  assert.deepEqual(save(db, space, beforeOptIn), original)

  const incomplete = entry({ inputs: ['Nonblank figures', '\t\n '] })
  save(db, space, incomplete)
  assert.throws(() => save(db, space, entry({ output: ' \n ' })), { status: 400 })
  assert.deepEqual(learningState(db, space), { enabled: true, observations: [] })

  let time = Date.UTC(2027, 2, 1)
  t.mock.method(Date, 'now', () => time)
  const first = entry({ title: 'March report' })
  const firstSaved = save(db, space, first)
  time += 1000
  const secondSaved = save(db, space, entry({ title: 'April report' }))
  assert.deepEqual(save(db, space, first), firstSaved)
  assert.deepEqual(learningState(db, space), {
    enabled: true,
    observations: [observation(secondSaved), observation(firstSaved)],
  })

  const storage = JSON.stringify(db.prepare('SELECT * FROM desk_routine_observations').all())
  assert.ok(storage.includes(firstSaved.id))
  assert.ok(storage.includes(secondSaved.id))
  for (const text of [firstSaved.title, secondSaved.title, firstSaved.output, ...firstSaved.inputs]) {
    assert.ok(!storage.includes(text), 'Learning history does not duplicate report content')
  }

  assert.deepEqual(setLearning(db, space, false), {
    enabled: false,
    observations: [observation(secondSaved), observation(firstSaved)],
  })
  const whileDisabled = entry()
  save(db, space, whileDisabled)
  assert.deepEqual(forget(db, space, firstSaved.id), {
    enabled: false,
    observations: [observation(secondSaved)],
  })
  assert.ok(reportHistory(db, space).some(({ id }) => id === firstSaved.id))
  setLearning(db, space, true)
  save(db, space, whileDisabled)
  save(db, space, first)
  assert.deepEqual(learningState(db, space), { enabled: true, observations: [observation(secondSaved)] })
})

test('scopes corrections by workspace and saved revision', (t) => {
  const db = database(t)
  const first = makeRoutine(db, 'Client one report')
  const second = makeRoutine(db, 'Client two report')
  setLearning(db, first, true)
  setLearning(db, second, true)
  const shared = entry()
  const firstSaved = save(db, first, shared)
  const secondSaved = save(db, second, shared)
  const onlyFirst = save(db, first, entry())

  assert.throws(() => correct(db, second, onlyFirst.id, 'Shorter, please.'), { status: 409 })
  assert.throws(() => forget(db, second, onlyFirst.id), { status: 409 })
  const exact = ` ${'📌'.repeat(149)} `
  assert.equal(exact.length, 300)
  assert.deepEqual(
    correct(db, first, firstSaved.id, exact).observations.find(({ id }) => id === shared.id),
    observation(firstSaved, exact),
  )
  assert.deepEqual(learningState(db, second), { enabled: true, observations: [observation(secondSaved)] })
  assert.deepEqual(
    correct(db, first, firstSaved.id, '   ').observations.find(({ id }) => id === shared.id),
    observation(firstSaved),
  )
  correct(db, first, firstSaved.id, 'Use three bullets.')
  assert.throws(
    () =>
      changeLearning(db, first, {
        action: 'correct',
        id: firstSaved.id,
        correction: 'Stale update',
        expected: '',
      }),
    { status: 409 },
  )
  routineStore(db, {
    action: 'revise',
    space: first,
    revision: 1,
    plan: {
      routine: { ...routine, name: 'Client one report', instructions: 'Summarize milestones.' },
      sources: [0, 1],
      layout: 'columns',
      accent: 'default',
    },
  })
  const latest = save(db, first, entry(), 2)
  assert.throws(() => correct(db, first, firstSaved.id, 'From another revision.'), { status: 409 })
  const learned = correct(db, first, latest.id, 'Use shorter headings.')
  assert.deepEqual(learned.observations[0], observation(latest, 'Use shorter headings.'))
  assert.deepEqual(
    learned.observations.find(({ id }) => id === shared.id),
    observation(firstSaved, 'Use three bullets.'),
  )
  setLearning(db, first, false)
  assert.throws(() => correct(db, first, latest.id, 'Learning is off.'))
  assert.deepEqual(learningState(db, first), { ...learned, enabled: false })
})

test('rejects malformed learning changes without modifying an observation', (t) => {
  const db = database(t)
  const space = makeRoutine(db)
  const ordinary = 'today'
  setLearning(db, space, true)
  const saved = save(db, space, entry())
  for (const action of [
    null,
    { action: 'constructor' },
    { action: 'learning', enabled: 'true' },
    { action: 'learning', enabled: true, title: 'Set without a saved entry' },
    { action: 'forget', id: 'not-a-uuid' },
    { action: 'correct', expected: '', id: '*', correction: 'Wrong ID.' },
    { action: 'correct', expected: '', id: saved.id, correction: 'x'.repeat(301) },
    { action: 'correct', expected: '', id: saved.id, correction: 'NUL\0' },
    { action: 'correct', expected: '', id: saved.id, correction: '\ud800' },
  ]) {
    assert.throws(() => changeLearning(db, space, action), { status: 400 })
  }
  assert.throws(() => setLearning(db, ordinary, true), { status: 400 })
  assert.throws(() => setLearning(db, `custom-${randomUUID()}`, true), { status: 400 })
  assert.deepEqual(learningState(db, space), { enabled: true, observations: [observation(saved)] })
})

test('keeps learning changes atomic with saved report mutations', (t) => {
  const db = database(t)
  const space = makeRoutine(db)
  setLearning(db, space, true)
  const report = entry()
  db.exec(`CREATE TRIGGER reject_observation BEFORE INSERT ON desk_routine_observations
    BEGIN SELECT RAISE(ABORT, 'observation failed'); END`)
  assert.throws(() => save(db, space, report), /observation failed/)
  assert.deepEqual(reportHistory(db, space), [])
  assert.deepEqual(learningState(db, space).observations, [])
  db.exec('DROP TRIGGER reject_observation')

  const saved = save(db, space, report)
  db.exec(`CREATE TRIGGER reject_removal BEFORE INSERT ON desk_routine_entry_removals
    BEGIN SELECT RAISE(ABORT, 'removal failed'); END`)
  assert.throws(() => remove(db, space, saved.id), /removal failed/)
  assert.deepEqual(reportHistory(db, space), [saved])
  assert.deepEqual(learningState(db, space).observations, [observation(saved)])
  db.exec('DROP TRIGGER reject_removal')
  remove(db, space, saved.id)
  assert.deepEqual(learningState(db, space).observations, [])
  assert.equal(db.prepare('SELECT count(*) AS total FROM desk_routine_observations').get().total, 0)
  assert.throws(() => save(db, space, report), { status: 409 })
})

test('persists per-space learning history and allows forgetting all while disabled', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-learning-'))
  const path = join(dir, 'workspace.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const original = new Store(path)
  let first, second, firstSaved, secondSaved
  try {
    first = makeRoutine(original.db, 'First report')
    second = makeRoutine(original.db, 'Second report')
    setLearning(original.db, first, true)
    setLearning(original.db, second, true)
    firstSaved = save(original.db, first, entry())
    secondSaved = save(original.db, second, entry())
    correct(original.db, first, firstSaved.id, 'Use three bullets.')
    setLearning(original.db, first, false)
  } finally {
    original.close()
  }

  const reopened = new Store(path)
  try {
    const { db } = reopened
    assert.deepEqual(learningState(db, first), {
      enabled: false,
      observations: [observation(firstSaved, 'Use three bullets.')],
    })
    assert.deepEqual(forget(db, first, '*'), { enabled: false, observations: [] })
    assert.deepEqual(reportHistory(db, first), [firstSaved])
    assert.deepEqual(learningState(db, second), { enabled: true, observations: [observation(secondSaved)] })
    assert.deepEqual(reportHistory(db, second), [secondSaved])
  } finally {
    reopened.close()
  }
})
