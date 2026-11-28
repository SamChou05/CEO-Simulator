import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureRules,
  captureTeam,
  portablePreset,
  readPresets,
  removeMemberRules,
  validatePreset,
} from '../src/teams/presets.mjs'
import { exportPreset, importPreset } from '../src/teams/transfer.mjs'

const project = {
  workers: ['Build', 'Design', 'Test', 'Lead'].map((name, i) => ({
    name,
    role: name,
    skin: i,
    id: 'worker-private-' + i,
    accountId: 'local-secret',
    cwd: '/never-export',
    archived: i === 1,
  })),
  completionRules: [
    {
      id: 'private-rule',
      fromAccount: 'local-secret',
      toAccount: 'local-secret',
      from: 'worker-private-0',
      to: 'worker-private-2',
      note: 'Review results',
      includeResult: false,
      defer: true,
    },
    {
      id: 'private-rule-2',
      fromAccount: 'local-secret',
      toAccount: 'local-secret',
      from: 'worker-private-2',
      to: 'worker-private-3',
      note: 'Count "checks": 2',
      includeResult: true,
      defer: false,
    },
    {
      id: 'private-rule-3',
      from: 'worker-private-1',
      to: 'worker-private-3',
      note: 'archived',
      includeResult: true,
      defer: false,
    },
  ],
}
const preset = {
  id: 'local-id',
  name: 'Test team',
  kind: 'team',
  members: captureTeam(project),
  rules: captureRules(project),
}

test('capture keeps only directed member slots and portable settings, even when an agent is removed', () => {
  assert.deepEqual(preset.rules, [
    { from: 0, to: 1, note: 'Review results', includeResult: false, defer: true },
    { from: 1, to: 2, note: 'Count "checks": 2', includeResult: true, defer: false },
  ])
  const duplicate = { ...project, workers: [...project.workers, { ...project.workers[2], archived: true }] }
  assert.deepEqual(captureRules(duplicate), [])
  assert.deepEqual(
    captureRules({
      ...project,
      completionRules: project.completionRules.map((r) => ({ ...r, paused: true })),
    }),
    [],
  )
  assert.deepEqual(removeMemberRules(preset.rules, 0), [{ ...preset.rules[1], from: 0, to: 1 }])
  assert.deepEqual(removeMemberRules(preset.rules, 1), [])
  const local = portablePreset({
    ...preset,
    rules: preset.rules.map((r) => ({ ...r, id: 'private', account: 'local-secret' })),
  })
  assert.deepEqual(readPresets(JSON.stringify([local])), [preset])
  const json = exportPreset(local)
  assert.doesNotMatch(json, /private|local-secret|never-export|local-id|archived/)
  assert.equal(JSON.parse(json).version, 2)
  const imported = importPreset(json, [], 'imported')
  assert.deepEqual(imported.preset, { ...preset, id: 'imported' })
  assert.equal(JSON.parse(exportPreset({ ...preset, rules: [] })).version, 1)
})

test('invalid, duplicate and hidden rule fields cannot alter a team preset', () => {
  const raw = exportPreset(preset)
  const document = JSON.parse(raw)
  for (const patch of [
    { from: 1 },
    { to: 23 },
    { from: -1 },
    { from: '0' },
    { defer: null },
    { includeResult: 1 },
    { note: 'x'.repeat(501) },
  ]) {
    const broken = { ...preset, rules: [{ ...preset.rules[0], ...patch }] }
    assert.ok(validatePreset(broken, []))
    assert.deepEqual(readPresets(JSON.stringify([broken])), [])
    assert.throws(() => exportPreset(broken))
  }
  assert.ok(validatePreset({ ...preset, rules: [...preset.rules, ...preset.rules] }, []))
  assert.throws(() => importPreset(raw.replace('"from": 0', '"from": 2, "from": 0'), [], 'id'), /Duplicate/)
  assert.throws(() => importPreset(raw.replace('"version": 2', '"version": 1'), [], 'id'))
  document.preset.rules[0].accountId = 'foreign'
  assert.throws(() => importPreset(JSON.stringify(document), [], 'id'), /unknown field/)
})

test('mixed team filters survive capture and transfer without broadening or hiding duplicate restrictions', () => {
  const filtered = {
    ...project,
    completionRules: project.completionRules.map((r, i) =>
      i === 1 ? { ...r, titleContains: 'Worker (QA)' } : r,
    ),
  }
  const copy = { ...preset, rules: captureRules(filtered) }
  assert.equal(copy.rules[1].titleContains, 'Worker (QA)')
  const raw = exportPreset(copy)
  assert.equal(JSON.parse(raw).version, 2)
  assert.deepEqual(importPreset(raw, [], 'imported').preset, { ...copy, id: 'imported' })
  assert.deepEqual(readPresets(JSON.stringify([copy])), [copy])
  assert.throws(
    () => importPreset(raw.replace('"titleContains":', '"titleContains":"other","titleContains":'), [], 'id'),
    /Duplicate/,
  )
  for (const invalid of ['', ' ', 'x'.repeat(101), '\ud800', null, 1, true]) {
    const bad = JSON.parse(raw)
    bad.preset.rules[1].titleContains = invalid
    assert.throws(() => importPreset(JSON.stringify(bad), [], 'id'), /filter/)
  }
})
