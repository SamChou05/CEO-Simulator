import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { previewBatch, reconcileRows } from '../src/teams/batch.mjs'
import { createMembers, workerPayload } from '../src/teams/create.mjs'
import { commitLibrary } from '../src/teams/library.mjs'
import {
  captureTeam,
  emptyRole,
  readPresets,
  roleAccount,
  roleFields,
  roleSettings,
  validateMembers,
} from '../src/teams/presets.mjs'
import { exportPreset } from '../src/teams/transfer.mjs'

const primary = {
  id: 'default',
  name: 'Default',
  provider: 'codex',
  online: true,
  signedIn: true,
  models: [{ id: 'Main', efforts: ['low'], defaultEffort: 'low' }],
  defaultModel: 'Main',
}
const studio = {
  ...primary,
  id: 'studio',
  name: 'Studio',
  models: [
    { id: 'Design', efforts: ['high'], defaultEffort: 'high' },
    { id: 'Shared', efforts: ['medium'], defaultEffort: 'medium' },
  ],
  defaultModel: 'Design',
}
const snapshot = { ...primary, accounts: [primary, studio] }
const project = { id: 'project', workers: [], model: 'Main', effort: 'low' }
const member = { ...emptyRole(), name: 'Ari', role: 'Review design' }
const choice = { ...member, accountId: studio.id }
const preset = { id: 'saved', name: 'Reviewer', kind: 'role', members: [member] }

test('account choices are local to preview and creation, never captured, saved, imported or exported', async (t) => {
  const draft = { ...preset, accountId: studio.id, members: [choice] }
  const worker = { ...choice, id: 'remote', codex: 'thread', cwd: '/work' }
  assert.deepEqual(captureTeam({ workers: [worker] }), [{ ...member, isolated: true }])
  assert.deepEqual(roleFields(choice, null), member)
  assert.deepEqual(readPresets(JSON.stringify([draft])), [preset])
  assert.equal(exportPreset(draft), exportPreset(preset))

  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let text
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => text } })
  t.after(() =>
    previous
      ? Object.defineProperty(globalThis, 'localStorage', previous)
      : Reflect.deleteProperty(globalThis, 'localStorage'),
  )
  await commitLibrary(
    t.name,
    { text: '', temporary: false, setText: (raw) => (text = raw) },
    undefined,
    draft,
  )
  assert.deepEqual(JSON.parse(text), [preset])
  assert.equal(choice.accountId, studio.id)

  const batch = previewBatch(project, draft, snapshot)
  assert.deepEqual(batch.preset, preset)
  assert.deepEqual(batch.read()[0].member, { ...member, accountId: 'default' })
  assert.deepEqual(previewBatch(project, draft).read()[0].member, member)
  assert.deepEqual(previewBatch({ ...project, demo: true }, draft, snapshot).read()[0].member, member)
  assert.ok(!Object.hasOwn(workerPayload(choice, { ...project, demo: true }), 'accountId'))
  assert.ok(!Object.hasOwn(workerPayload(member, project), 'accountId'))
  assert.equal(workerPayload(choice, project).accountId, studio.id)
})

test('runtime model and effort validation use the same account as dispatch', () => {
  assert.equal(roleAccount(choice, project, snapshot), studio)
  assert.deepEqual(roleSettings(choice, project, snapshot), { model: 'Design', effort: 'high' })
  const shared = { ...project, model: 'Shared' }
  assert.deepEqual(roleSettings(choice, shared, snapshot), { model: 'Shared', effort: 'medium' })
  const validate = (overrides, p = project) => validateMembers([{ ...choice, ...overrides }], p, snapshot)[0]
  assert.equal(validate({ effort: 'high' }), '')
  assert.equal(validate({ effort: 'medium' }, shared), '')
  assert.match(validate({ effort: 'low' }), /effort/)
  assert.match(validate({ model: 'Main' }), /account default/)
  assert.match(validate({ model: 'Main' }, shared), /project default/)
  assert.equal(validate({ accountId: 'default', model: 'Main', effort: 'low' }), '')
  assert.match(validate({ accountId: 'default', model: 'Design' }), /model/)
  assert.deepEqual(roleSettings({ ...choice, model: ' Shared ' }, project, snapshot), {
    model: 'Shared',
    effort: 'medium',
  })
})

test('a missing, ambiguous or disconnected account cannot borrow Default, including across reconnects', () => {
  for (const accountId of [undefined, '', null, ' studio', 'other', ['studio']]) {
    const row = { ...choice, accountId }
    assert.match(validateMembers([row], project, snapshot)[0], /account/)
    assert.deepEqual(roleSettings(row, project, snapshot), {})
  }
  for (const accounts of [
    [primary, studio, studio],
    [primary, { ...studio, provider: 'other' }],
    [primary, { ...studio, accountChanged: true }],
    [primary, { ...studio, signedIn: false }],
    [primary, { ...studio, online: false }],
    [primary],
    [],
  ]) {
    const scope = { ...snapshot, accounts }
    assert.match(validateMembers([choice], project, scope)[0], /account|Studio/)
    assert.deepEqual(validateMembers([choice], { ...project, demo: true }, scope), [''])
  }
  assert.deepEqual(roleSettings(choice, project, primary), {})
  assert.deepEqual(validateMembers([{ ...choice, accountId: 'default' }], project, primary), [''])
  assert.deepEqual(validateMembers([member], project, { online: false }), [''])
  assert.match(
    validateMembers([member], project, { online: false, accountChanged: true })[0],
    /Sign-in changed/,
  )
})

test('a partial batch survives reconnect and resumes only missing roles on their approved accounts', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Team', '/fixture', 'main')
  seed.model = 'Main'
  db.save(seed)
  const clients = [primary, studio].map((a) => ({
    ...a,
    client: Object.assign(new EventEmitter(), { ...a, accountDefault: a.defaultModel }),
  }))
  const c = new Coordinator(db, new CodexPool(clients))
  const [p] = c.projects
  const team = {
    ...preset,
    kind: 'team',
    members: [{ ...member, name: 'Lead', lead: true }, member, { ...member, name: 'QA' }],
  }
  const batch = previewBatch(p, team, c.snapshot())
  t.after(() => batch.dismiss())
  const initial = batch
    .read()
    .map((row) => (row.slot === 2 ? { ...row, member: { ...choice, name: 'QA', effort: 'high' } } : row))
  batch.update(initial)
  const calls = []
  async function act(type, payload) {
    calls.push([payload.name, payload.accountId])
    const result = await c.action({ key: id(), type, project: p.id, ...payload })
    if (calls.length === 1) clients[1].client.emit('offline', 'Disconnected')
    return result
  }
  const run = () => {
    const remaining = batch.read().filter((row) => row.result.status !== 'created')
    return createMembers(
      remaining.map((r) => r.member),
      p,
      act,
      (index, result) => {
        const { slot, member } = remaining[index]
        batch.update(
          batch
            .read()
            .map((r) =>
              r.slot === slot
                ? { ...r, result, attemptedName: member.name, attemptedAccountId: member.accountId }
                : r,
            ),
        )
      },
    )
  }
  await run()
  assert.deepEqual(
    batch.read().map((r) => r.result.status),
    ['pending', 'created', 'failed'],
  )
  assert.equal(previewBatch(p, team, c.snapshot()), batch)
  const pending = batch.read()[2].member
  assert.equal(pending.accountId, studio.id)
  assert.match(validateMembers([pending], p, c.snapshot())[0], /Studio/)
  clients[1].client.emit('ready')
  assert.deepEqual(validateMembers([pending], p, c.snapshot()), [''])
  await run()
  assert.deepEqual(calls, [
    ['Ari', 'default'],
    ['QA', 'studio'],
    ['QA', 'studio'],
    ['Lead', 'default'],
  ])
  assert.deepEqual(
    db.load()[0].workers.map((w) => [w.name, w.accountId, w.lead]),
    [
      ['Ari', 'default', false],
      ['QA', 'studio', false],
      ['Lead', 'default', true],
    ],
  )
  assert.deepEqual(p.tasks, [])
})

test('a lost reply matches the requested name and account, even after editing the pending role', () => {
  const rows = [
    {
      slot: 0,
      member: { ...member, accountId: 'default' },
      result: { status: 'failed', error: 'Connection lost' },
      attemptedName: choice.name,
      attemptedAccountId: choice.accountId,
    },
  ]
  const wrong = { id: 'default-agent', name: 'ARI' }
  const right = { id: 'studio-agent', name: 'Ari', accountId: studio.id }
  assert.equal(reconcileRows(rows, [wrong]), rows)
  assert.equal(reconcileRows(rows, [wrong, right]), rows)
  assert.equal(reconcileRows(rows, [{ ...right, archived: true }]), rows)
  assert.deepEqual(reconcileRows(rows, [right])[0].result, { status: 'found', id: right.id })
  const legacy = [{ ...rows[0], attemptedAccountId: undefined, member: choice }]
  assert.equal(reconcileRows(legacy, [right]), legacy)
  assert.deepEqual(reconcileRows(legacy, [wrong])[0].result, { status: 'found', id: wrong.id })
})
