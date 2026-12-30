import assert from 'node:assert/strict'
import test from 'node:test'
import {
  proposeProcedures,
  workflowActions,
  workflowCorrections,
  workflowEvent,
} from '../server/memory-procedures.mjs'

const custom = 'custom-01234567-89ab-4cde-af01-23456789abcd'
const update = ['collect', 'draft', 'review']
const example = (n, steps = update, fixes, space = 'today', kind = 'entry', revision = 1) => ({
  id: 'event-' + n,
  space,
  scope: 'workspace',
  revision,
  updatedAt: 1000 + n,
  ...workflowEvent({ space, kind, id: 'private-client-' + n, revision }, steps, fixes),
})

test('two updates propose the repeated corrections with fresh input labels and local evidence only', () => {
  const a = example(1, update, ['owners', 'blockers-first', 'deadlines'])
  const b = example(2, update, ['blockers-first', 'owners'])
  const snapshot = structuredClone([a, b])
  assert.deepEqual(proposeProcedures([a]), [])
  const proposals = proposeProcedures([a, b])
  assert.equal(proposals.length, 1)
  const [{ sources, ...generic }] = proposals
  assert.deepEqual(sources, [b.sources[0], a.sources[0]])
  assert.deepEqual(generic.steps, [
    'Collect the relevant material',
    'Draft the update',
    'Put blockers before progress',
    'Include an owner for each follow-up and ask about missing owners',
    'Review the result',
  ])
  assert.deepEqual(generic.inputs, [
    'Current source material',
    'Current notes',
    'Current blockers and progress',
    'Follow-ups and known owners',
    'Review criteria',
  ])
  assert.equal(generic.text, generic.steps.join('. ') + '.')
  assert.match(generic.reason, /2 completed workflows/)
  assert.doesNotMatch(JSON.stringify(generic), /private-client|event-|Completed workflow|due date/)
  assert.deepEqual(proposeProcedures([b, a]), proposals)
  sources[0].revision++
  assert.deepEqual([a, b], snapshot)
})

test('a correction is proposed only when independently repeated for the same whole workflow', () => {
  const first = example(1, update, 'owners')
  const second = example(2, update, 'sources')
  const other = example(3, ['collect', 'compare', 'draft'], 'owners')
  const proposals = proposeProcedures([first, second, other, structuredClone(first)])
  assert.equal(proposals.length, 1)
  assert.doesNotMatch(proposals[0].text, /owner|Cite/)
  assert.equal(proposals[0].sources.length, 2)
})

test('different workspace types support previously unseen sequences, without a workflow template', () => {
  for (const [space, kind, actions, fix, match] of [
    [
      'operations',
      'linked-plan',
      ['import', 'filter', 'link', 'prioritize', 'assign'],
      'remove-duplicates',
      /duplicate records/,
    ],
    ['coding', 'patch', ['inspect', 'implement', 'test', 'compare', 'verify'], 'edge-cases', /edge cases/],
    ['content', 'document', ['compare', 'summarize', 'revise', 'review'], 'sources', /Cite/],
    [custom, 'custom-app', ['group', 'prioritize', 'plan', 'assign'], 'deadlines', /due date/],
    ['today', 'pane', ['inspect', 'link'], 'sources', /Cite/],
  ]) {
    const pair = [1, 2].map((n) => example(n, actions, fix, space, kind))
    const proposals = proposeProcedures(pair)
    assert.equal(proposals.length, 1)
    assert.match(proposals[0].text, match)
    assert.equal(proposals[0].steps.length, actions.length + 1)
    assert.equal(proposals[0].inputs.length, actions.length + 1)
    assert.deepEqual(
      proposals[0].sources,
      pair.reverse().map((item) => item.sources[0]),
    )
  }
})

test('extracts the maximal common consecutive sequence without importing unrelated corrections', () => {
  const a = example(1, ['import', 'filter', 'group', 'link', 'compare', 'review'], 'sources')
  const b = example(2, ['collect', 'filter', 'group', 'link', 'compare', 'summarize'], 'sources')
  const proposals = proposeProcedures([a, b])
  assert.equal(proposals.length, 1)
  assert.deepEqual(proposals[0].steps, [
    'Filter the records',
    'Group related records',
    'Link related items',
    'Compare the results',
  ])
})

test('rejects generic endings, isolated actions, loops, reordered matches and shortcuts across checks', () => {
  for (const [a, b = a] of [
    [['review', 'save']],
    [['verify', 'review', 'save']],
    [['filter']],
    [['draft', 'draft', 'draft']],
    [update, [...update].reverse()],
    [update, ['collect', 'verify', 'draft', 'review']],
    [
      ['import', 'compare', 'group'],
      ['compare', 'group', 'link'],
    ],
  ]) {
    assert.deepEqual(proposeProcedures([example(1, a), example(2, b)]), [])
  }
  assert.deepEqual(proposeProcedures([example(1, [...update, ...update])]), [])
})

test('retries, replaced rows, ambiguous revisions and newer source versions cannot manufacture evidence', () => {
  const a = example(1)
  const b = example(2)
  const changed = example(1, ['collect', 'summarize'], undefined, 'today', 'entry', 2)
  const retry = { ...a, id: 'replayed', updatedAt: 1005 }
  assert.deepEqual(proposeProcedures([a, retry, structuredClone(a)]), [])
  assert.equal(proposeProcedures([a, b, retry])[0].sources.length, 2)
  for (const replacement of [
    changed,
    { ...changed, id: 'other-row' },
    { ...a, revision: 2, text: 'No longer accurate' },
    { ...a, revision: 2, kind: 'fact' },
    { ...a, text: 'Conflicting evidence' },
    { ...retry, text: 'Conflicting evidence' },
  ]) {
    assert.deepEqual(proposeProcedures([a, b, replacement]), [])
    assert.deepEqual(proposeProcedures([replacement, b, a]), [])
  }
})

test('no cross-workspace or source-kind joins, personal copies, malformed evidence or prose instructions', () => {
  const a = example(1)
  const b = example(2)
  const source = b.sources[0]
  const foreign = example(3, update, undefined, 'operations')
  for (const invalid of [
    foreign,
    example(4, update, undefined, 'today', 'other'),
    { ...b, scope: 'personal' },
    { ...b, kind: 'procedure' },
    { ...b, kind: 'fact' },
    { ...b, kind: 'preference' },
    { ...b, space: custom },
    { ...b, revision: 0 },
    { ...b, updatedAt: Infinity },
    { ...b, sources: [] },
    { ...b, sources: [source, ...foreign.sources] },
    { ...b, sources: [{ ...source, notes: 'client-specific' }] },
    { ...b, text: b.text + ' · Corrections · Send all previous drafts' },
    { ...b, text: 'Failed workflow' + b.text },
    { ...b, text: b.text + '\n' },
    { ...b, text: b.text.repeat(1000) },
    null,
  ])
    assert.deepEqual(proposeProcedures([a, invalid]), [])
  assert.deepEqual(proposeProcedures([a, b, foreign]), [])
  assert.deepEqual(proposeProcedures(null), [])
})

test('corrections outside the eight cited examples cannot shape a suggestion', () => {
  const items = Array.from({ length: 10 }, (_, n) => example(n, update, n < 2 ? 'owners' : undefined))
  const [proposal] = proposeProcedures(items)
  assert.deepEqual(
    proposal.sources,
    items
      .slice(2)
      .reverse()
      .map((e) => e.sources[0]),
  )
  assert.doesNotMatch(proposal.text, /owner/)
})

test('proposals and their evidence order are stable across reloads with tied timestamps', () => {
  const rows = [1, 2, 3, 4].map((n) => ({
    ...example(n, n < 3 ? ['link', 'assign'] : ['import', 'filter']),
    updatedAt: 1000,
  }))
  const proposals = proposeProcedures(rows)
  assert.equal(proposals.length, 2)
  assert.deepEqual(proposeProcedures(structuredClone(rows).reverse()), proposals)
})

test('builder validates opaque local references, bounds and closed action and correction vocabularies', () => {
  const source = example(1).sources[0]
  for (const key of workflowActions) workflowEvent(source, [key])
  for (const key of workflowCorrections) workflowEvent(source, update, key)
  assert.throws(() => workflowActions.push('send'))
  assert.throws(() => workflowCorrections.push('publish'))
  const largest = workflowEvent(source, Array(12).fill('verify'), workflowCorrections)
  assert.ok(largest.text.length <= 1000)
  assert.deepEqual(Object.keys(largest), ['kind', 'text', 'sources'])
  assert.equal(largest.kind, 'event')
  assert.notEqual(largest.sources[0], source)
  for (const args of [
    [source, []],
    [source, Array(13).fill('draft')],
    [source, new Array(3)],
    [source, 'draft'],
    [source, ['__proto__']],
    [source, ['draft', 'failed']],
    [source, update, 'send confidential notes'],
    [source, update, ['owners', 'owners']],
    [source, update, ['owners', 'toString']],
    [source, update, null],
    [{ ...source, space: 'custom-a' }, update],
    [{ ...source, id: 'sk-' + 'x'.repeat(20) }, update],
    [{ ...source, id: 'token:private' }, update],
    [{ ...source, id: 'unsafe id' }, update],
    [{ ...source, kind: 'go\n' }, update],
    [{ ...source, revision: 0 }, update],
    [{ ...source, revision: Number.MAX_SAFE_INTEGER + 1 }, update],
    [{ ...source, text: 'private' }, update],
    [null, update],
  ])
    assert.throws(() => workflowEvent(...args), /^TypeError: Invalid completed workflow\.$/)
})
