import assert from 'node:assert/strict'
import test from 'node:test'
import { normalizePlan } from '../server/missions/index.mjs'
import { parseProposal, proposalSchema } from '../server/missions/proposals.mjs'
import { makeProject } from '../server/store.mjs'
import { turnContext } from '../server/turn-context.mjs'

const p = makeProject('Planning', '/fixture', 'main')
const lead = { id: 'lead', name: 'Ada', role: 'Planner', lead: true }
p.workers.push(lead, { id: 'old', name: 'Former owner', archived: true })
const task = { worker: lead.id, title: 'Plan keyboard support', planOnly: true }
const step = {
  id: 'audit',
  worker: lead.id,
  title: 'Review keyboard support',
  context: '',
  files: 'src/menu',
  expected: 'Document all focus traps',
  review: true,
  deps: [],
  codeDeps: [],
}
const plan = { goal: 'Improve accessibility', steps: [step] }
const specialist = {
  stage: step.id,
  name: 'Kai',
  role: 'Accessibility reviewer',
  instructions: 'Test by keyboard.\nReport focus traps.',
  reason: 'The team lacks screen reader expertise.',
}
const parse = (data) => parseProposal(p, task, 'run', JSON.stringify(data))

test('only planning asks for a nullable, strictly advisory specialist', () => {
  assert.deepEqual(proposalSchema.required, ['goal', 'steps', 'specialist'])
  const [profile, empty] = proposalSchema.properties.specialist.anyOf
  assert.deepEqual(empty, { type: 'null' })
  assert.equal(profile.additionalProperties, false)
  assert.deepEqual(profile.required, Object.keys(specialist))
  assert.deepEqual(Object.keys(profile.properties), profile.required)
  const context = (planOnly) => turnContext(p, lead, { ...task, planOnly }, [], 0)
  assert.match(context(true), /specialist to null.*active worker ID/)
  assert.doesNotMatch(context(false), /specialist/)
})

test('a suggestion leaves the roster and executable plan intact and legacy output stays unchanged', () => {
  const before = structuredClone(p)
  const proposal = parse({ ...plan, specialist: { ...specialist, name: ' Kai ' } })
  assert.deepEqual(proposal.specialist, specialist)
  assert.deepEqual(normalizePlan(proposal), normalizePlan(plan))
  assert.deepEqual(p, before)
  for (const data of [plan, { ...plan, specialist: null }])
    assert.ok(!Object.hasOwn(parse(data), 'specialist'))
})

test('a suggestion must target one exact stage with an active owner', () => {
  for (const stage of [' audit', 'Audit', 'unknown', lead.id, null, [step.id]])
    assert.throws(() => parse({ ...plan, specialist: { ...specialist, stage } }), /step ID/)
  for (const worker of ['old', specialist.name, '', ' lead'])
    assert.throws(() => parse({ ...plan, steps: [{ ...step, worker }], specialist }), /active worker IDs/)
  assert.throws(() => parse({ ...plan, steps: [{ ...step, specialist }] }), /unapproved/)
})

test('suggestions cannot smuggle creation settings, impersonate workers or omit fields', () => {
  for (const value of [
    false,
    '',
    [specialist],
    [specialist, specialist],
    { ...specialist, lead: true },
    { ...specialist, accountId: 'work' },
    { ...specialist, isolated: true },
    { ...specialist, id: lead.id },
  ])
    assert.throws(() => parse({ ...plan, specialist: value }), /unapproved/)
  for (const key of Object.keys(specialist)) {
    const missing = { ...specialist }
    delete missing[key]
    assert.throws(() => parse({ ...plan, specialist: missing }), /missing/)
    assert.throws(() => parse({ ...plan, specialist: { ...specialist, [key]: {} } }), /specialist/i)
  }
})

test('generated profile text is bounded and identity fields stay on one line', () => {
  const suggest = (patch) => parse({ ...plan, specialist: { ...specialist, ...patch } })
  for (const [key, max] of Object.entries({ name: 80, role: 500, instructions: 4000, reason: 500 })) {
    assert.equal(suggest({ [key]: 'a'.repeat(max) }).specialist[key].length, max)
    assert.throws(() => suggest({ [key]: 'a'.repeat(max + 1) }), /Specialist/)
  }
  for (const patch of [
    { name: ' ' },
    { role: '' },
    { reason: ' ' },
    { name: 'Kai\nLead' },
    { role: 'QA\u202e' },
  ])
    assert.throws(() => suggest(patch), /Specialist/)
})
