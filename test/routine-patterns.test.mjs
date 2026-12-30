import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { suggestRoutine } from '../server/routine-patterns.mjs'
import { routineStore } from '../server/routine-store.mjs'
import { Store } from '../server/store.mjs'

const routine = {
  name: 'Private Northwind workflow',
  instructions: 'Compare figures for Northwind and use the internal report format.',
  fields: ['Client and project', 'Current figures', 'Previous week'],
}
const version = {
  revision: 1,
  routine,
  fieldIds: ['initial-0', 'initial-1', 'initial-2'],
  layout: 'columns',
  accent: 'default',
}

const report = (number, createdAt, input, output, extra = {}) => ({
  id: `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`,
  revision: 1,
  createdAt,
  title: `Private update ${number}`,
  inputs: ['Northwind / Atlas', input, 'Historical baseline'],
  output,
  ...extra,
})
const first = report(
  1,
  100,
  'New subscribers: 24',
  'New subscribers rose to 24 compared with the previous week.',
)
const second = report(
  2,
  200,
  'New subscribers: 32',
  'New subscribers rose to 32 compared with the previous week.',
  {
    inputs: ['  NORTHWIND   /  ＡＴＬＡＳ  ', 'New subscribers: 32', 'Historical baseline'],
  },
)
const observation = ({ id, revision, createdAt, title }, correction = '') => ({
  id,
  revision,
  createdAt,
  title,
  correction,
})
const learn = (...observations) => ({ enabled: true, observations })
const from = (...entries) =>
  suggestRoutine(version, entries, learn(...entries.map((entry) => observation(entry))))

test('suggestions summarize a repeatable process without copying prior inputs, output, titles or client names', () => {
  const suggestion = from(first, second)
  assert.deepEqual(suggestion.exampleIds, [second.id, first.id])
  assert.equal(suggestion.revision, version.revision)
  assert.equal(suggestion.preference, '')
  assert.match(suggestion.instructions, /fresh values for|fresh values supplied for every routine field/)
  assert.match(suggestion.instructions, /both are supplied/)
  assert.match(suggestion.instructions, /one summary.*no additional sections/)
  assert.match(suggestion.reason, /opted into learning/)
  assert.match(suggestion.id, /^[a-f0-9]{64}$/)
  assert.doesNotMatch(
    JSON.stringify(suggestion),
    /northwind|atlas|subscriber|historical baseline|private update|internal report format/iu,
  )
  assert.deepEqual(Object.keys(suggestion).sort(), [
    'exampleIds',
    'id',
    'instructions',
    'preference',
    'reason',
    'revision',
  ])
  assert.ok(suggestion.instructions.length + suggestion.preference.length <= 2_000)
})

test('learns only current opted-in observations joined to existing saved entries', () => {
  const optedIn = learn(observation(second), observation(first))
  assert.equal(suggestRoutine(version, [second, first], { ...optedIn, enabled: false }), null)
  assert.equal(suggestRoutine(version, [second, first], learn(observation(first))), null)
  assert.equal(suggestRoutine(version, [second], optedIn), null)
  assert.equal(
    suggestRoutine(
      version,
      [second, first],
      learn(observation(second), { ...observation(first), createdAt: 1 }),
    ),
    null,
  )

  const legacy = { ...first, revision: 2 }
  assert.equal(
    suggestRoutine(version, [second, legacy], learn(observation(second), observation(legacy))),
    null,
  )
  assert.equal(suggestRoutine(version, [second, legacy], optedIn), null)
  assert.equal(suggestRoutine({ ...version, revision: 2 }, [second, first], optedIn), null)
})

test('requires a matching explicit client, sponsor, customer or project name', () => {
  for (const field of ['Client', 'Project sponsor', 'Customer name', 'Project', 'Client / Project']) {
    const named = { ...version, routine: { ...routine, fields: [field, 'Current figures', 'Previous week'] } }
    const entries = [first, second]
    const learning = learn(...entries.map((entry) => observation(entry)))
    assert.deepEqual(suggestRoutine(named, entries, learning).exampleIds, [second.id, first.id], field)
  }
  const unscoped = {
    ...version,
    routine: { ...routine, fields: ['Notes for the client', 'Current figures', 'Previous week'] },
  }
  assert.equal(
    suggestRoutine(unscoped, [first, second], learn(observation(first), observation(second))),
    null,
  )
  for (const name of [
    'Northwind / Apollo',
    'Northwind Limited / Atlas',
    'Southwind / Atlas',
    'North-wind / Atlas',
    '',
    'Unknown',
  ]) {
    assert.equal(from(first, { ...second, inputs: [name, ...second.inputs.slice(1)] }), null, name)
  }
  for (const value of ['—', 'N/A', 'unknown', 'same as before', 'x'.repeat(161)]) {
    assert.equal(
      from(...[first, second].map((entry) => ({ ...entry, inputs: [value, ...entry.inputs.slice(1)] }))),
      null,
      value,
    )
  }
  const separated = {
    ...version,
    routine: { ...routine, fields: ['Customer', 'Project name', 'Weekly figures'] },
  }
  const one = { ...first, inputs: ['Northwind', 'Atlas', '24'] }
  const two = { ...second, inputs: ['Northwind', 'Apollo', '32'] }
  assert.equal(suggestRoutine(separated, [two, one], learn(observation(two), observation(one))), null)
})

test('retries, copies and changes to formatting alone do not establish repeated work', () => {
  assert.equal(suggestRoutine(version, [first, first], learn(observation(first), observation(first))), null)
  const copied = {
    ...second,
    inputs: ['NORTHWIND / ATLAS', ' NEW SUBSCRIBERS — 24! ', 'HISTORICAL BASELINE.'],
    output: 'NEW SUBSCRIBERS ROSE TO 24, compared with the previous week!',
  }
  assert.equal(from(first, copied), null)
  assert.equal(
    from(first, { ...second, inputs: first.inputs }),
    null,
    'A rewrite of identical inputs does not count',
  )
  assert.equal(from(first, { ...second, output: first.output }), null, 'Changed inputs alone do not count')
  assert.equal(from(first, { ...second, inputs: [first.inputs[0], '', ''] }), null)
  assert.equal(from(first, { ...second, output: '   ' }), null)
})

test('chooses the latest eligible pair across groups and retains a stable pattern key for dismissal', () => {
  const next = report(3, 400, 'New subscribers: 41', 'New subscribers rose to 41 this week.')
  const otherA = report(4, 190, 'Renewals: 14', 'Renewals were 14 this week.', {
    inputs: ['Fabrikam', '14', '13'],
  })
  const otherB = report(5, 300, 'Renewals: 16', 'Renewals were 16 this week.', {
    inputs: ['Fabrikam', '16', '14'],
  })
  const singleton = report(6, 500, 'New figures 88', 'New figures moved to 88.', {
    inputs: ['Umbrella', '88', '71'],
  })
  const pattern = from(first, singleton, otherA, second, next, otherB)
  assert.deepEqual(pattern.exampleIds, [next.id, second.id])
  assert.equal(pattern.id, from(first, second).id)
  assert.notEqual(pattern.id, from(otherA, otherB).id)
  const changed = [first, second].map((entry) => ({ ...entry, revision: 2 }))
  assert.notEqual(
    pattern.id,
    suggestRoutine({ ...version, revision: 2 }, changed, learn(...changed.map((entry) => observation(entry))))
      .id,
  )
  assert.notEqual(
    pattern.id,
    suggestRoutine(
      { ...version, routine: { ...routine, name: 'Different routine' } },
      [first, second],
      learn(observation(first), observation(second)),
    ).id,
  )
})

test('requires two explicit matching formatting corrections to suggest an optional preference', () => {
  const phrase = 'Keep the summary to three bullets.'
  const changed = 'Use exactly 3 bullet points in the summary.'
  const preference = (a, b) =>
    suggestRoutine(version, [second, first], learn(observation(second, a), observation(first, b))).preference
  assert.equal(preference(phrase, changed), 'Use three bullets in the summary.')
  assert.equal(preference(phrase, ''), '')
  assert.equal(preference(phrase, 'Keep the summary to two bullets.'), '')
  assert.equal(preference(phrase, 'Use at most three bullets.'), '')
  assert.equal(
    preference('Use at most 3 bullet points.', 'Use at most three bullets.'),
    'Use up to three bullets in the summary.',
  )
  assert.equal(
    preference('Repeat the Northwind Atlas agreement.', 'Repeat the Northwind Atlas agreement.'),
    '',
  )
  assert.equal(preference(first.output, first.output), '')
  assert.equal(preference('Use three bullets for Northwind.', 'Use three bullets for Northwind.'), '')
  assert.equal(preference('Use plain language.', 'Write in simple language.'), 'Use plain language.')
})

test('joins the real SQLite inspection shape and ignores duplicate or removed saves', (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const space = `custom-${randomUUID()}`
  const inspect = () => routineStore(store.db, { action: 'inspect', space })
  const save = ({ id, title, inputs, output }) =>
    routineStore(store.db, {
      action: 'save',
      revision: 1,
      space,
      entry: { id, title, inputs, output },
    })
  const suggestion = (observed) => {
    const { versions, entries } = inspect()
    return suggestRoutine(versions[0], entries, learn(...observed))
  }
  routineStore(store.db, { action: 'create', space, routine })
  const saved = save(first)
  assert.deepEqual(save(first), saved)
  assert.equal(suggestion([observation(saved), observation(saved)]), null)
  const next = save(second)
  const observed = [observation(next), observation(saved)]
  assert.deepEqual(suggestion(observed).exampleIds, [next.id, saved.id])
  routineStore(store.db, { action: 'remove', space, id: saved.id })
  assert.equal(suggestion(observed), null)
})
