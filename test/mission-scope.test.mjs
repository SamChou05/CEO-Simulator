import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'
import { charge, tagUsageMessage } from '../server/usage/budget.mjs'
import { presentProject } from '../server/workspace-tools.mjs'

const source = await readFile(new URL('../src/missions/scope.ts', import.meta.url), 'utf8')
const { missionScope } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)

const mission = (id, ...ids) => ({
  id,
  goal: id,
  at: 1,
  steps: ids.map((task, i) => ({ id: 's' + i, task })),
})
const task = (id, worker, fields) => ({ id, worker, deps: [], ...fields })

test('requires one selected local mission and never infers a run from task IDs or labels', () => {
  const run = mission('a', 'recorded')
  const p = { tasks: [task('mission:a:s0', 'agent', { mission: 'a', step: 's0' })], messages: [] }
  assert.equal(missionScope(p, 'a'), undefined)
  p.missions = [run]
  for (const id of [undefined, '', ' ', 'b', ' a', 123]) assert.equal(missionScope(p, id), undefined)
  for (const missions of [[run, run], [{ id: 'a' }], [mission('a')], [mission('a', null, ' ')]]) {
    assert.equal(missionScope({ ...p, missions }, 'a'), undefined)
  }
  // An unavailable assignment retains its recorded identity without acquiring a substitute owner.
  const scope = missionScope(p, 'a')
  assert.equal(scope.mission, run)
  assert.deepEqual(scope.tasks, new Set(['recorded']))
  assert.equal(scope.owners.size, 0)
  const other = { ...p, missions: [mission('a', 'different')] }
  assert.deepEqual(missionScope(other, 'a').tasks, new Set(['different']))
})

test('includes nested delegates and separates only direct external prerequisites, even across missions', () => {
  const run = mission('one', 'verify', 'build')
  const p = {
    missions: [mission('two', 'library'), run],
    tasks: [
      task('leaf', 'archived', { parent: 'child', status: 'cancelled', deps: ['external'] }),
      task('child', 'shared', { parent: 'build', deps: ['leaf', 'library'], codeDeps: ['library'] }),
      task('build', 'lead', { deps: ['child', 'library'] }),
      task('verify', 'shared', { deps: ['build', 'external'] }),
      task('library', 'lib', { deps: ['upstream'] }),
      task('external', 'external-owner'),
      task('upstream', 'distant'),
      task('library-child', 'other', { parent: 'library' }),
      task('consumer', 'other', { deps: ['verify'] }),
      task('unrelated', 'shared'),
    ],
    messages: [
      { id: 'mine', task: 'leaf', from: 'archived', to: 'shared' },
      { id: 'elsewhere', task: 'unrelated', from: 'shared', to: 'stranger' },
      { id: 'theirs', task: 'library', from: 'lib', to: 'shared' },
    ],
  }
  const before = structuredClone(p)
  const scope = missionScope(p, 'one')
  assert.deepEqual(scope, {
    mission: run,
    tasks: new Set(['verify', 'build', 'child', 'leaf']),
    messages: new Set(['mine']),
    owners: new Set(['lead', 'shared', 'archived']),
    participants: new Set(['lead', 'shared', 'archived', 'lib', 'external-owner']),
    prerequisites: new Set(['library', 'external']),
  })
  assert.deepEqual(p, before)
  scope.tasks.clear()
  p.tasks.find((t) => t.id === 'build').deps = []
  assert.deepEqual(missionScope(p, 'one').tasks, new Set(['verify', 'build', 'child', 'leaf']))
  assert.deepEqual(missionScope(p, 'two').messages, new Set(['theirs']))
})

test('projected peer deliveries match charged roots, including legacy replies from another assignment', () => {
  const peer = { id: 'peer', run: { delivery: 'question' } }
  const p = {
    demo: true,
    workers: [{ id: 'owner' }, peer, { id: 'recipient' }, { id: 'sender' }],
    missions: [mission('one', 'a'), mission('two', 'ab')],
    tasks: [task('a', 'owner'), task('delegate', 'owner', { parent: 'a' }), task('ab', 'peer')],
    messages: [{ id: 'question', from: 'owner', to: 'peer', task: 'delegate', kind: 'question' }],
    issues: [],
    notes: [],
  }
  const followup = { id: 'forward', from: 'peer', to: 'recipient' }
  tagUsageMessage(p, followup)
  delete peer.run
  p.messages.unshift(
    followup,
    { id: 'answer', from: 'peer', to: 'owner', task: 'ab', replyTo: 'question' },
    { id: 'nested', from: 'sender', to: 'peer', replyTo: 'answer' },
    { id: 'resume', to: 'owner', task: 'ab', resume: 'delegate', replyTo: 'other' },
    { id: 'missing', to: 'owner', replyTo: 'gone', task: 'a' },
    { id: 'other', from: 'peer', to: 'outside', task: 'ab' },
    { id: 'counter', from: 'owner', to: 'peer', task: 'a', replyTo: 'other' },
    { id: 'override', to: 'outside', usageRoot: 'task:ab', resume: 'a', task: 'a' },
    { id: 'a', to: 'owner', usageRoot: 'message:a', task: 'a' },
    { id: 'chat', from: 'owner', to: 'peer' },
  )
  const snapshot = JSON.parse(JSON.stringify(presentProject(p)))
  const scope = missionScope(snapshot, 'one')
  assert.deepEqual(scope.messages, new Set(['question', 'forward', 'answer', 'nested', 'resume', 'missing']))
  assert.deepEqual(scope.participants, new Set(['owner', 'peer', 'sender', 'recipient']))
  assert.deepEqual(scope.owners, new Set(['owner']))
  for (const [id, root] of [
    ['one', 'task:a'],
    ['two', 'task:ab'],
  ]) {
    const charged = p.messages.filter((m) => charge(p, undefined, m).root === root)
    assert.deepEqual(missionScope(snapshot, id).messages, new Set(charged.map((m) => m.id)))
  }
})

test('cycles terminate and each reply uses the same fallback as the usage ledger, in either order', () => {
  const p = {
    missions: [mission('run', 'a')],
    tasks: [task('b', 'second', { parent: 'a' }), task('a', 'first', { parent: 'b' }), task('x', 'other')],
    messages: [
      { id: 'tail', replyTo: 'left' },
      { id: 'left', replyTo: 'right', task: 'x' },
      { id: 'right', replyTo: 'left', task: 'b' },
      { id: 'self', replyTo: 'self', task: 'a' },
      { id: 'detached', replyTo: 'detached' },
    ],
  }
  const charged = p.messages.filter((m) => charge(p, undefined, m).root === 'task:a')
  for (const messages of [p.messages, p.messages.toReversed()]) {
    const scope = missionScope({ ...p, messages }, 'run')
    assert.deepEqual(scope.tasks, new Set(['a', 'b']))
    assert.deepEqual(scope.messages, new Set(charged.map((m) => m.id)))
  }
})

test('damaged rows and duplicate identities cannot supply arbitrary owners or reply sources', () => {
  const p = {
    missions: [null, mission('run', 'a', 'a')],
    tasks: [
      null,
      task('a', 'lead', { deps: [null, {}, ' ', 'missing'] }),
      task('d', null, { parent: 'a', deps: 'bad' }),
      task('conflict', 'one', { parent: 'a' }),
      task('conflict', 'two'),
    ],
    messages: [
      null,
      { id: ' ', task: 'a' },
      { id: 'x', task: 'a' },
      { id: 'x', task: 'elsewhere' },
      { id: 'reply', replyTo: 'x', task: 'a' },
      { id: 'bad', usageRoot: {}, task: 'a' },
      { id: 'ok', task: 'd', from: {}, to: '' },
    ],
  }
  const scope = missionScope(p, 'run')
  assert.deepEqual(scope.tasks, new Set(['a', 'd']))
  assert.deepEqual(scope.prerequisites, new Set(['missing']))
  assert.deepEqual(scope.messages, new Set(['ok']))
  assert.deepEqual(scope.participants, new Set(['lead']))
})

test('deep reversed histories can be traversed without recursion or repeated full scans', () => {
  const size = 15_000
  const p = {
    missions: [mission('deep', 't0')],
    tasks: Array.from({ length: size }, (_, i) =>
      task('t' + i, 'lead', { parent: i ? 't' + (i - 1) : undefined }),
    ).reverse(),
    messages: Array.from({ length: size }, (_, i) =>
      i ? { id: 'm' + i, replyTo: 'm' + (i - 1) } : { id: 'm0', task: 't' + (size - 1) },
    ).reverse(),
  }
  const scope = missionScope(p, 'deep')
  assert.equal(scope.tasks.size, size)
  assert.equal(scope.messages.size, size)
  assert.deepEqual(scope.participants, new Set(['lead']))
})
