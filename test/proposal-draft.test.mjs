import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { routineStore } from '../server/routine-store.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/proposalDraft.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { readProposal, remapProposal } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const routine = { name: 'Weekly update', instructions: 'Summarize progress.', fields: ['Progress', 'Budget'] }
const plan = { routine, sources: [1, -1], layout: 'writing-first', accent: 'blue' }
const draft = {
  plan,
  base: 2,
  fieldIds: ['initial-0', 'revision-2-1'],
  labels: ['Status', 'Notes'],
  messages: ['  Add a budget field\r\n', 'Keep the existing notes.'],
}
const read = (value) => readProposal(JSON.stringify(value))

test('reads exact routine proposal text and temporary duplicate field sources', () => {
  const value = {
    ...draft,
    plan: {
      ...plan,
      sources: [1, 1],
      routine: { ...routine, name: 'x'.repeat(48), instructions: '🧪'.repeat(1000) },
    },
    labels: ['  Status  ', 'x'.repeat(60)],
    messages: ['', ' \t\n ', '  Keep punctuation & emoji 🧪.\r\n ', '🧪'.repeat(2000)],
  }
  assert.deepEqual(read(value), value)
  assert.deepEqual(read({ ...draft, target: 1, messages: [] }), { ...draft, target: 1, messages: [] })
})

test('rejects malformed envelopes, revisions, field identities, and messages', () => {
  for (const raw of ['', '{', 'null', '[]', '1', JSON.stringify(draft) + '{}']) {
    assert.equal(readProposal(raw), undefined, raw)
  }
  const invalid = [
    { plan: undefined },
    { fieldIds: undefined },
    { labels: undefined },
    { messages: undefined },
    { entries: [] },
    { base: 0 },
    { base: '2' },
    { base: 2.5 },
    { base: Number.MAX_SAFE_INTEGER + 1 },
    { target: null },
    { target: 0 },
    { target: 2 },
    { target: 3 },
    { target: '1' },
    { fieldIds: ['initial-0'] },
    { fieldIds: ['initial-0', 'initial-0'] },
    { fieldIds: ['initial-0', 'initial-6'] },
    { fieldIds: ['initial-0', 'revision-2-6'] },
    { fieldIds: ['initial-0', 'revision-02-1'] },
    { fieldIds: ['initial-0', 'revision-1-1'] },
    { fieldIds: ['initial-0', 'revision-3-1'] },
    { fieldIds: ['initial-0', 1] },
    { fieldIds: ['initial-0', 'Notes'] },
    { labels: ['Status', ' status '] },
    { labels: ['Status', 'Line\nbreak'] },
    { labels: ['Status', 'x'.repeat(61)] },
    { messages: ['', '', '', '', ''] },
    { messages: ['x'.repeat(4001)] },
    { messages: [{ text: 'A message' }] },
    { messages: null },
  ]
  for (const extra of invalid) assert.equal(read({ ...draft, ...extra }), undefined, JSON.stringify(extra))
  assert.equal(readProposal(JSON.stringify(draft).replace('{', '{"__proto__":{},')), undefined)
})

test('rejects invalid server plans, out-of-range mappings, and entry data', () => {
  for (const extra of [
    { layout: 'grid' },
    { accent: 'red' },
    { sources: [1] },
    { sources: [0, 2] },
    { sources: [0, -2] },
    { sources: [0, 0.5] },
    { sources: [0, '1'] },
    { sources: { 0: 0, 1: 1 } },
    { inputs: ['private draft value'] },
  ]) {
    assert.equal(read({ ...draft, plan: { ...plan, ...extra } }), undefined, JSON.stringify(extra))
  }
  for (const extra of [
    { name: 'x'.repeat(49) },
    { name: 'Name\u202e' },
    { name: '   ' },
    { instructions: 'x'.repeat(2001) },
    { instructions: '\n\t ' },
    { instructions: 'Use\0this' },
    { instructions: 'Unpaired: \ud800' },
    { fields: [] },
    { fields: ['1', '2', '3', '4', '5', '6', '7'] },
    { fields: ['Progress', ' progress '] },
    { fields: ['Progress', 'x'.repeat(61)] },
    { fields: ['Progress', 'Budget\u0085'] },
    { output: 'private entry output' },
  ]) {
    assert.equal(
      read({ ...draft, plan: { ...plan, routine: { ...routine, ...extra } } }),
      undefined,
      JSON.stringify(extra),
    )
  }
})

test('remaps stable IDs through server revisions, renames and a replacement with the same label', (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const space = 'custom-' + randomUUID()
  const command = (body) => routineStore(db, { space, ...body })
  command({ action: 'create', routine })
  const {
    versions: [before],
  } = command({
    action: 'revise',
    revision: 1,
    plan: {
      ...plan,
      routine: { ...routine, fields: ['Status', 'Notes', 'Budget'] },
      sources: [0, -1, 1],
    },
  })
  const saved = read({
    ...draft,
    base: before.revision,
    fieldIds: before.fieldIds,
    labels: before.routine.fields,
    plan: {
      ...plan,
      routine: {
        ...routine,
        fields: ['Renamed status', 'Previous notes', 'New field', 'Other status', 'Cost'],
      },
      sources: [0, 1, -1, 0, 2],
    },
  })
  assert.ok(saved)
  const {
    versions: [current],
  } = command({
    action: 'revise',
    revision: before.revision,
    plan: { ...plan, routine: { ...routine, fields: ['Costs', 'Notes', 'Progress'] }, sources: [2, -1, 0] },
  })
  const snapshot = structuredClone(saved)
  const updated = remapProposal(saved, current)
  assert.deepEqual(updated, {
    ...saved,
    plan: { ...saved.plan, sources: [2, -1, -1, 2, 0] },
    base: current.revision,
    fieldIds: current.fieldIds,
    labels: current.routine.fields,
  })
  assert.deepEqual(read(updated), updated)
  assert.deepEqual(saved, snapshot)
  assert.notEqual(updated.fieldIds, current.fieldIds)
  assert.notEqual(updated.labels, current.routine.fields)
})
