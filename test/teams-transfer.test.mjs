import assert from 'node:assert/strict'
import test from 'node:test'
import { starters } from '../src/teams/presets.mjs'
import { exportPreset, importPreset, MAX_TRANSFER_BYTES } from '../src/teams/transfer.mjs'

const agent = {
  name: 'Sol',
  role: 'Check accessibility',
  skin: 4,
  lead: false,
  instructions: 'Inspect labels and focus order.',
  model: 'example',
  effort: 'high',
  isolated: null,
}
const role = { name: 'Accessibility reviewer', kind: 'role', members: [agent] }
const team = {
  name: 'Review pair',
  kind: 'team',
  members: [
    { ...agent, isolated: true },
    { ...agent, name: 'Lin', lead: true, isolated: false },
  ],
}
const file = (preset = role) => ({ format: 'relay.team-preset', version: 1, preset })
const read = (raw) => importPreset(raw, starters, 'new-id')
const reject = (value) => assert.throws(() => read(JSON.stringify(value)))

test('role and team files round-trip portable settings with a fresh local ID', () => {
  for (const fixture of [role, team]) {
    const raw = exportPreset({ id: 'local', ...fixture })
    assert.deepEqual(JSON.parse(raw), file(fixture))
    assert.deepEqual(read(raw), { originalName: fixture.name, preset: { ...fixture, id: 'new-id' } })
  }
})

test('exports omit runtime details, project settings and unexpected fields', () => {
  const source = {
    id: 'private-id',
    ...role,
    name: ' Accessibility reviewer ',
    workerLimit: 10,
    members: [{ ...agent, name: ' Sol ', id: 'worker', cwd: '/private', chat: ['secret'], run: {} }],
  }
  assert.deepEqual(JSON.parse(exportPreset(source)), file())
})

test('preview reserves a distinct title across starter and saved presets without changing agent names', () => {
  const library = Object.freeze([...starters, { ...role, id: 'saved', name: 'Feature squad 2' }])
  const raw = JSON.stringify(file({ ...team, name: '  FEATURE SQUAD ' }))
  const { preset, originalName } = importPreset(raw, library, 'new')
  assert.equal(originalName, 'FEATURE SQUAD')
  assert.deepEqual(preset, { ...team, id: 'new', name: 'FEATURE SQUAD 3' })
  assert.throws(() => importPreset(raw, library, 'saved'))
})

test('malformed, unversioned and foreign files are rejected', () => {
  for (const raw of ['', ' ', '{', 'null', '[]', 'true', JSON.stringify(role)]) assert.throws(() => read(raw))
  for (const change of [
    { version: 2 },
    { version: '1' },
    { version: undefined },
    { format: 'other' },
    { preset: null },
  ])
    reject({ ...file(), ...change })
})

test('unknown fields and permission overrides are rejected at every level', () => {
  for (const extra of [{ permissions: {} }, { id: 'existing' }, { workerLimit: 3 }, { ['__proto__']: {} }]) {
    reject({ ...file(), ...extra })
    reject(file({ ...role, ...extra }))
    reject(file({ ...role, members: [{ ...agent, ...extra }] }))
  }
  for (const key of Object.keys(agent)) reject(file({ ...role, members: [{ ...agent, [key]: undefined }] }))
})

test('duplicate keys cannot disguise a different version or lead setting', () => {
  const raw = JSON.stringify(file())
  assert.throws(() => read(raw.replace('"version":1', '"version":2,"version":1')))
  assert.throws(() => read(raw.replace('"lead":false', '"lead":false,"l\\u0065ad":true')))
})

test('one invalid member rejects the entire transfer without coercing settings', () => {
  for (const fields of [
    { lead: 'false' },
    { lead: 0 },
    { isolated: 'true' },
    { isolated: 1 },
    { skin: 256 },
    { instructions: [] },
    { role: ' ' },
    { model: null },
    { effort: {} },
    { name: ' LIN ' },
    { lead: true },
  ])
    reject(file({ ...team, members: [{ ...agent, ...fields }, team.members[1]] }))
  for (const change of [
    { members: [] },
    { members: [null] },
    { kind: 'role' },
    { kind: 'task' },
    { name: ' ' },
  ])
    reject(file({ ...team, ...change }))
})

test('limits apply to the complete UTF-8 file and to team size', () => {
  assert.equal(MAX_TRANSFER_BYTES, 512 * 1024)
  const raw = JSON.stringify(file({ ...role, name: 'Équipe' }))
  const full = raw + ' '.repeat(MAX_TRANSFER_BYTES - Buffer.byteLength(raw))
  assert.equal(read(full).preset.name, 'Équipe')
  assert.throws(() => read(full + ' '))
  const members = Array.from({ length: 100 }, (_, i) => ({ ...agent, name: 'Agent ' + i }))
  assert.equal(read(JSON.stringify(file({ ...team, members }))).preset.members.length, 100)
  reject(file({ ...team, members: [...members, agent] }))
  assert.throws(() => exportPreset({ ...team, id: 'large', members: [...members, agent] }))
})

test('instructions containing markup, code and JSON-looking text remain literal', () => {
  const instructions = 'throw new Error("inert")\n<script>1</script>\n{"lead":true, "note":"x:y"}'
  const raw = JSON.stringify(file({ ...role, members: [{ ...agent, instructions }] }))
  assert.deepEqual(read(raw).preset.members[0], { ...agent, instructions })
})

test('single-line labels cannot conceal a second setting or reverse text direction', () => {
  reject(file({ ...role, name: 'Review\nLead' }))
  for (const field of ['role', 'name', 'model', 'effort']) {
    reject(file({ ...role, members: [{ ...agent, [field]: 'Test\u202evalue' }] }))
  }
})

test('a compact file at the byte limit can still be exported and imported again', () => {
  const content = file()
  const padding = MAX_TRANSFER_BYTES - Buffer.byteLength(JSON.stringify(content))
  content.preset = {
    ...role,
    members: [{ ...agent, instructions: agent.instructions + 'x'.repeat(padding) }],
  }
  const { preset } = read(JSON.stringify(content))
  const exported = exportPreset(preset)
  assert.equal(Buffer.byteLength(exported), MAX_TRANSFER_BYTES)
  assert.deepEqual(read(exported).preset, preset)
})
