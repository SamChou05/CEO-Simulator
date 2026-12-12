import assert from 'node:assert/strict'
import test from 'node:test'
import {
  captureTeam,
  emptyRole,
  readPresets,
  resolveNames,
  starters,
  uniqueName,
  validateMembers,
  validatePreset,
} from '../src/teams/presets.mjs'

const member = (name, fields) => ({ ...emptyRole(2), name, role: 'Review tests', ...fields })
const preset = { id: 'saved', name: 'QA', kind: 'role', members: [member('Kit')] }
const project = {
  workers: [
    { id: 'a1', name: 'Kit' },
    { id: 'a2', name: 'Lee', archived: true },
  ],
  workerLimit: 0,
}

test('starters work with project defaults and without model data', () => {
  assert.ok(starters.some((s) => s.kind === 'role' && s.name === 'Independent reviewer'))
  assert.ok(starters.some((s) => s.kind === 'team' && s.name === 'Feature squad' && s.members.length > 1))
  for (const starter of starters) {
    assert.equal(validatePreset(starter, starters), '')
    assert.deepEqual(
      validateMembers(starter.members, { workers: [] }),
      starter.members.map(() => ''),
    )
    for (const role of starter.members) {
      assert.ok(role.instructions)
      assert.equal(role.isolated, null)
    }
  }
})

test('capture keeps active worker settings only and makes a fresh worktree choice portable', () => {
  const worker = {
    ...member('Kit', {
      instructions: 'Test admin roles.',
      lead: true,
      skin: 19,
      model: 'alpha',
      effort: 'high',
    }),
    id: 'old',
    codex: 'thread',
    cwd: '/isolated/checkout',
    branch: 'codex/old',
    chat: [{ text: 'draft' }],
    run: { turn: 'working' },
    pos: { x: 10, y: 20 },
  }
  const workers = [worker, { name: 'Cai', role: 'Plan', skin: 3 }, { ...worker, archived: true }]
  const roles = captureTeam({ workers, workerLimit: 4, isolated: true })
  assert.deepEqual(roles, [
    member('Kit', {
      instructions: 'Test admin roles.',
      lead: true,
      skin: 19,
      model: 'alpha',
      effort: 'high',
      isolated: true,
    }),
    { ...emptyRole(3), name: 'Cai', role: 'Plan', isolated: false },
  ])
  assert.equal(captureTeam({ workers, demo: true })[0].isolated, null)
  roles[0].name = 'Someone else'
  assert.equal(worker.name, 'Kit')
})

test('storage rejects corrupt rows, duplicate names and reserved IDs, and drops unknown fields', () => {
  for (const raw of ['', '{', 'null', '1', '{}']) assert.deepEqual(readPresets(raw), [])
  const custom = { ...preset, id: 'other', name: 'Build', members: [member('Rio', { isolated: true })] }
  const rows = [
    null,
    { ...preset, members: [null] },
    { ...preset, members: [member('Kit', { isolated: 'false' })] },
    { ...preset, id: starters[0].id },
    { ...preset, name: starters[0].name.toUpperCase() },
    { ...preset, workerLimit: 9, members: [member('  Kit ', { cwd: 'checkout', fork: 'old', chat: [] })] },
    { ...preset, name: 'Other' },
    { ...custom, name: ' qa  ' },
    custom,
  ]
  assert.deepEqual(readPresets(JSON.stringify(rows)), [preset, custom])
})

test('a preset needs a unique title, the correct number of members and at most one lead', () => {
  const validate = (fields) => validatePreset({ ...preset, ...fields }, [preset, ...starters])
  assert.equal(validate({ name: 'qa' }), '')
  assert.match(validate({ id: 'new', name: ' QA ' }), /already in use/)
  assert.match(validate({ name: ' ' }), /preset name/)
  assert.match(validate({ kind: 'team', members: [] }), /at least one/)
  assert.equal(validate({ kind: 'team' }), '')
  const members = [member('June', { lead: true }), member('May', { lead: true })]
  assert.match(validate({ members }), /exactly one/)
  assert.match(validate({ kind: 'team', members }), /one team lead/)
  assert.match(validate({ kind: 'team', members: [member('Cai'), member(' CAI ')] }), /different name/)
})

test('invalid fields are caught both before saving and before creating agents', () => {
  for (const fields of [
    { name: ' ' },
    { role: '\n' },
    { instructions: false },
    { skin: -1 },
    { skin: 1.5 },
    { skin: 256 },
    { lead: 'false' },
    { model: null },
    { effort: 1 },
    { isolated: 1 },
  ]) {
    const members = [member('Pal', fields)]
    assert.ok(validatePreset({ ...preset, members }, []))
    assert.ok(validateMembers(members, project)[0])
  }
  assert.equal(validateMembers([member('Pal', { skin: 255 })], project)[0], '')
})

test('suggestions avoid active names, exact IDs and later members without mutating the template', () => {
  assert.equal(uniqueName(' QA ', [' Qa ', 'QA 2']), 'QA 3')
  const members = [' kit ', 'Kit 2', 'a1', 'A1', 'Lee', 'a2', 'KIT'].map((name) => member(name))
  const issues = validateMembers(members, project)
  assert.deepEqual(issues.map(Boolean), [true, false, true, true, false, false, true])
  assert.equal(validateMembers([member('A1')], project)[0], '')
  const result = resolveNames(members, project.workers)
  assert.deepEqual(
    result.map((m) => m.name),
    ['kit 3', 'Kit 2', 'a1 2', 'A1', 'Lee', 'a2', 'KIT 4'],
  )
  assert.deepEqual(
    validateMembers(result, project),
    members.map(() => ''),
  )
  assert.equal(members[0].name, ' kit ')
  assert.equal(resolveNames([emptyRole()], project.workers)[0].name, '')
})

test('only creation requires compatible overrides, using worker, project and account defaults in order', () => {
  const snapshot = {
    models: [
      { id: 'alpha', efforts: ['high'] },
      { id: 'beta', efforts: ['low'] },
    ],
    defaultModel: 'alpha',
  }
  const p = { ...project, model: 'beta', effort: 'low' }
  const members = [
    member('A', { model: 'alpha', effort: 'high' }),
    member('B', { effort: 'low' }),
    member('C', { effort: 'high' }),
    member('D', { model: 'retired' }),
    member('E', { model: 'alpha' }),
  ]
  assert.equal(validatePreset({ ...preset, kind: 'team', members }, []), '')
  const issues = validateMembers(members, p, snapshot)
  assert.deepEqual(issues.map(Boolean), [false, false, true, true, false])
  assert.match(issues[2], /effort/)
  assert.match(issues[3], /model/)
  assert.equal(validateMembers([members[2]], project, snapshot)[0], '')
  assert.ok(validateMembers([members[0]], p)[0])
  assert.deepEqual(
    validateMembers(members, { ...p, demo: true }),
    members.map(() => ''),
  )
})
