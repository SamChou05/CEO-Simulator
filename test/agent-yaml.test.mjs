import assert from 'node:assert/strict'
import test from 'node:test'
import { agentYaml, readAgentYaml } from '../src/teams/agentYaml.mjs'

test('agent YAML round-trips only reusable preferences as text', () => {
  const expected = {
    name: 'true',
    role: 'Audit: releases #2',
    instructions: 'Review 🧪\n  Keep indentation\n---\nReport risks.',
    model: 'gpt-5.4',
    effort: 'high',
  }
  const yaml = agentYaml({
    ...expected,
    accountId: 'private-id',
    cwd: '/private',
    chat: ['private'],
    lead: true,
    receiveDelegation: true,
    isolated: true,
    skin: 5,
  })
  assert.doesNotMatch(yaml, /private|lead|skin|isolated|receiveDelegation/)
  assert.deepEqual(readAgentYaml(yaml), expected)
  assert.deepEqual(readAgentYaml('name: Scout\nrole: Inspect changes'), {
    name: 'Scout',
    role: 'Inspect changes',
    model: '',
    effort: '',
    instructions: '',
  })
})

test('agent YAML rejects extra authority, ambiguous scalars and invalid or oversized files', () => {
  const base = 'name: Nova\nrole: Review\n'
  for (const suffix of [
    'lead: true',
    'accountId: studio',
    'checkout: shared',
    'receiveDelegation: false',
    '__proto__: test',
    'name: Eve',
    'instructions: [run]',
    'model: true',
    'effort: 1',
    'model: "a\\nb"',
    'instructions: &a hello\nmodel: *a',
    'instructions: !extra test',
    '---\nname: Other\nrole: Other',
  ])
    assert.throws(() => readAgentYaml(base + suffix), undefined, suffix)
  assert.throws(() => readAgentYaml('name: Nova'), /name and role/)
  assert.throws(() => readAgentYaml(base + 'instructions: ' + '長'.repeat(180000)), /512 KiB/)
})
