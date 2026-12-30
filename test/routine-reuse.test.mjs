import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/workbench/reuse.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { reuseEntry, reuseOptions } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const version = (revision, fieldIds, fields) => ({
  revision,
  fieldIds,
  routine: { name: 'Team update', instructions: 'Summarize team progress.', fields },
  layout: 'columns',
  accent: 'default',
})

const from = version(2, ['progress', 'budget', 'owner', 'notes'], ['Progress', 'Budget', 'Owner', 'Notes'])
const current = version(
  4,
  ['replacement', 'progress', 'cost', 'notes'],
  ['Budget', 'Status', 'Cost', 'Notes'],
)
const entry = {
  revision: 2,
  id: '11111111-1111-4111-8111-111111111111',
  title: 'Last week',
  output: 'Prior writing must stay in history.',
  createdAt: 1,
  inputs: ['  Shipped 🧪\r\nWaiting for feedback.\t ', '  $200  ', '\t\n\u00a0', ''],
}

test('offers nonblank historical inputs and matches only stable IDs after a revision', () => {
  assert.deepEqual(reuseOptions(entry, from, current), [
    { id: 'progress', label: 'Progress', value: entry.inputs[0], match: 'progress' },
    { id: 'budget', label: 'Budget', value: entry.inputs[1], match: null },
  ])

  const samePositionAndLabel = version(5, ['progress', 'budget-v2'], ['Progress', 'Budget'])
  assert.equal(reuseOptions(entry, from, samePositionAndLabel)[1]?.match, null)
})

test('creates a fresh editor with only explicitly mapped values and current labels', () => {
  const selected = new Map([
    ['budget', 'cost'],
    ['progress', 'progress'],
  ])
  const argumentsBefore = structuredClone([entry, from, current, selected])
  assert.deepEqual(reuseEntry(entry, from, current, selected), {
    title: '',
    output: '',
    fields: [
      { id: 'progress', label: 'Status', value: entry.inputs[0] },
      { id: 'cost', label: 'Cost', value: entry.inputs[1] },
    ],
  })
  assert.deepEqual([entry, from, current, selected], argumentsBefore)

  assert.deepEqual(reuseEntry(entry, from, current, new Map([['budget', 'replacement']])), {
    title: '',
    output: '',
    fields: [{ id: 'replacement', label: 'Budget', value: entry.inputs[1] }],
  })
})

test('accepts legacy entries with the original version and exact input-length limits', () => {
  const first = version(1, ['initial-0'], ['Progress'])
  const later = version(4, ['init-added', 'initial-0'], ['Budget', 'Status'])
  const { revision, ...legacy } = entry
  const value = ' ' + '🧪'.repeat(3999) + '\n'
  const saved = { ...legacy, inputs: [value] }
  assert.deepEqual(reuseOptions(saved, first, later), [
    { id: 'initial-0', label: 'Progress', value, match: 'initial-0' },
  ])
  assert.deepEqual(reuseEntry(saved, first, later, new Map([['initial-0', 'initial-0']])), {
    title: '',
    output: '',
    fields: [{ id: 'initial-0', label: 'Status', value }],
  })
  assert.deepEqual(reuseOptions(saved, { ...first, revision: 2 }, later), [])
})

test('rejects empty, unknown, duplicate and blank mappings atomically', () => {
  const invalid = [
    [],
    [['missing', 'progress']],
    [['progress', 'missing']],
    [['progress', 'budget']],
    [['owner', 'cost']],
    [['notes', 'notes']],
    [
      ['progress', 'progress'],
      ['budget', 'progress'],
    ],
    [
      ['progress', 'progress'],
      ['notes', 'notes'],
    ],
  ]
  for (const selection of invalid) {
    assert.equal(reuseEntry(entry, from, current, new Map(selection)), undefined, JSON.stringify(selection))
  }
})

test('rejects malformed input data and ambiguous version field identities', () => {
  const selected = new Map([['progress', 'progress']])
  for (const invalid of [
    { ...entry, revision: 1 },
    { ...entry, inputs: ['Only one value'] },
    { ...entry, inputs: ['x'.repeat(8001), ...entry.inputs.slice(1)] },
    { ...entry, inputs: ['Split surrogate: \ud800', ...entry.inputs.slice(1)] },
    { ...entry, inputs: ['NUL: \0', ...entry.inputs.slice(1)] },
    { ...entry, inputs: [null, ...entry.inputs.slice(1)] },
    { ...entry, inputs: new Array(entry.inputs.length) },
  ]) {
    assert.deepEqual(reuseOptions(invalid, from, current), [])
    assert.equal(reuseEntry(invalid, from, current, selected), undefined)
  }
  for (const invalid of [
    { ...from, fieldIds: ['progress', 'progress', 'owner', 'notes'] },
    { ...from, fieldIds: ['progress', '', 'owner', 'notes'] },
    { ...from, routine: { ...from.routine, fields: ['Only one label'] } },
  ]) {
    assert.deepEqual(reuseOptions(entry, invalid, current), [])
    assert.equal(reuseEntry(entry, invalid, current, selected), undefined)
  }
  for (const invalid of [
    { ...current, fieldIds: ['progress', 'progress', 'cost', 'notes'] },
    { ...current, routine: { ...current.routine, fields: ['Budget', 'Status', 'Cost'] } },
  ]) {
    assert.deepEqual(reuseOptions(entry, from, invalid), [])
    assert.equal(reuseEntry(entry, from, invalid, selected), undefined)
  }
})
