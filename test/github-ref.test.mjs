import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { githubRef } from '../server/github/ref.mjs'
import { assignmentState } from '../server/github/related.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const link = { repo: 'Example-1/relay.UI_v2', kind: 'pr', number: 7 }
const rejects = (value) => assert.throws(() => githubRef(value), /^Error: Invalid GitHub reference\./)

test('GitHub references distinguish legacy tasks from explicitly unlinked tasks', () => {
  assert.equal(githubRef(undefined), undefined)
  assert.equal(githubRef(null), null)
})

test('GitHub references keep only the exact item identity and preserve repository casing', () => {
  for (const ref of [
    link,
    { repo: 'a/.github', kind: 'issue', number: 1 },
    { repo: 'A'.repeat(39) + '/' + 'b'.repeat(100), kind: 'pr', number: 2147483647 },
  ]) {
    const input = Object.freeze({ ...ref, title: 'private', body: 'private', metadata: { token: 'private' } })
    const result = githubRef(input)
    assert.notEqual(result, input)
    assert.deepEqual(result, ref)
  }
})

test('GitHub references reject malformed shapes, unsupported kinds and invalid GraphQL Int numbers', () => {
  for (const value of [
    'Example/relay',
    false,
    0,
    {},
    { repo: link.repo, number: 7 },
    Object.assign([], link),
    Object.create(link),
    { ...link, kind: 'pull' },
    { ...link, kind: ['pr'] },
    { ...link, repo: [link.repo] },
    Object.defineProperty({ ...link }, 'repo', { get: () => assert.fail('Unexpected getter') }),
  ])
    rejects(value)
  for (const number of [undefined, null, true, '7', 0, -1, 0.5, NaN, Infinity, 2147483648, 2 ** 53, 7n])
    rejects({ ...link, number })
})

test('GitHub references reject URLs, ambiguous paths and invalid owner or repository names', () => {
  for (const repo of [
    '',
    '/relay',
    'owner/',
    'owner',
    'owner/.',
    'owner/..',
    'owner/relay/',
    'owner/relay\n',
    ' owner/relay',
    '-owner/relay',
    'owner-/relay',
    'bad_owner/relay',
    'owner/relay#1',
    'owner/relay?query',
    'owner/%2e%2e',
    'owner/../relay',
    'owner/sub/relay',
    'https://github.com/owner/relay.git',
    'git@github.com:owner/relay',
    'a'.repeat(40) + '/relay',
    'owner/' + 'b'.repeat(101),
  ])
    rejects({ ...link, repo })
  assert.throws(
    () => githubRef({ ...link, repo: 'private-token@github.com/owner/relay' }),
    (error) => {
      assert.doesNotMatch(error.message, /private-token/)
      return true
    },
  )
})

const context = 'GitHub pull request #7 · Open\nhttps://github.com/' + link.repo + '/pull/7'
const changed = /Linked GitHub tasks changed/

function fixture(t, seed = []) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Garden', '/fixture', 'main')
  project.paused = true
  project.workers.push({ id: 'ari', name: 'Ari', chat: [] }, { id: 'bea', name: 'Bea', chat: [] })
  project.tasks.push(...seed)
  store.save(project)
  let coordinator = new Coordinator(store, new EventEmitter())
  const restore = () => {
    coordinator = new Coordinator(store, new EventEmitter())
  }
  const act = (type, data) =>
    coordinator.action({ type, key: id(), project: project.id, worker: 'ari', title: 'Check focus', ...data })
  const snapshot = () => coordinator.snapshot().projects[0]
  const tasks = () => snapshot().tasks
  const task = (key) => tasks().find((row) => row.id === key)
  const state = (ref = link) => assignmentState(snapshot(), ref)
  return { act, restore, tasks, task, state, snapshot }
}

test('Coordinator persists a task link across context edits and only allows removing it', async (t) => {
  const { act, restore, tasks, task } = fixture(t)

  await assert.rejects(act('task', { github: { ...link, number: 0 } }), /Invalid GitHub reference/)
  assert.equal(tasks().length, 0)
  const plain = await act('task', { context })
  const linked = await act('task', { context, github: { ...link, body: 'private' } })
  restore()
  assert.equal(task(plain).github, null)
  assert.deepEqual(task(linked).github, link)

  await act('editTask', { id: linked, context: 'No source text' })
  restore()
  assert.equal(task(linked).context, 'No source text')
  assert.deepEqual(task(linked).github, link)
  for (const change of [{ repo: 'fork/relay.UI_v2' }, { kind: 'issue' }, { number: 8 }])
    await assert.rejects(act('editTask', { id: linked, github: { ...link, ...change } }), /GitHub link/)
  assert.deepEqual(task(linked).github, link)
  assert.equal(task(linked).context, 'No source text')

  await act('editTask', { id: linked, context, github: null })
  restore()
  assert.equal(task(linked).context, context)
  assert.equal(task(linked).github, null)
  await assert.rejects(act('editTask', { id: linked, github: link }), /GitHub link/)
  assert.ok(tasks().every((row) => row.status === 'queued' && row.github === null))
})

test('same-owner edits invalidate a stale issue confirmation even before the other tab refreshes', async (t) => {
  const { act, state, task, tasks, restore } = fixture(t)
  const github = { ...link, kind: 'issue' }
  const id = await act('task', { github, title: 'Inspect release notes' })
  const expectedGitHub = state(github).scope
  const expectedAssignmentVersion = task(id).assignmentVersion
  const title = 'Restore keyboard focus'
  await act('editTask', { id, expectedAssignmentVersion, title })
  assert.notEqual(task(id).assignmentVersion, expectedAssignmentVersion)
  restore()
  await assert.rejects(act('task', { github, title, expectedGitHub }), changed)
  assert.equal(tasks().length, 1)
  const fresh = state(github).scope
  assert.notEqual(fresh, expectedGitHub)
  assert.ok(!fresh.includes(title))
  await act('task', { github, title: 'Verify keyboard focus', expectedGitHub: fresh })
  assert.equal(tasks().length, 2)
})

test('only one of two tabs can assign against the same GitHub confirmation', async (t) => {
  const { act, restore, tasks, state } = fixture(t)
  const expectedGitHub = state().scope
  const attempts = [id(), id()].map((key) => ({ key, github: link, expectedGitHub }))
  const results = await Promise.allSettled(attempts.map((draft) => act('task', draft)))
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.match(results.find((result) => result.status === 'rejected').reason.message, changed)
  const winner = attempts[results.findIndex((result) => result.status === 'fulfilled')]
  restore()
  assert.deepEqual(
    tasks().map((row) => row.id),
    [winner.key],
  )
  // An actual transport retry must still return the first result after reload.
  assert.equal(await act('task', winner), winner.key)
  await assert.rejects(act('task', { github: link }), changed)
  assert.equal(tasks().length, 1)

  const confirmed = state().scope
  await act('task', { github: link, expectedGitHub: confirmed })
  await assert.rejects(act('task', { github: link, expectedGitHub: confirmed }), changed)
  assert.equal(tasks().length, 2)
  assert.ok(tasks().every((row) => row.status === 'queued' && !Object.hasOwn(row, 'expectedGitHub')))
})

test('legacy reassignment and cancellation invalidate confirmation but deliberate unlinking is allowed', async (t) => {
  const legacy = { id: id(), title: 'Original', context, worker: 'ari', status: 'queued', deps: [], at: 1 }
  const { act, restore, task, state } = fixture(t, [legacy])
  const initial = state().scope
  await assert.rejects(act('task', { github: link }), changed)
  await act('reassign', { id: legacy.id, worker: 'bea' })
  await assert.rejects(act('task', { github: link, expectedGitHub: initial }), changed)
  const moved = state().scope
  await act('cancel', { id: legacy.id, worker: 'bea' })
  await assert.rejects(act('task', { github: link, expectedGitHub: moved }), changed)
  const replacement = await act('task', { github: link, worker: 'bea', expectedGitHub: state().scope })
  // Same number of tasks and same assignee, but the outstanding task changed.
  await assert.rejects(act('task', { github: link, expectedGitHub: moved }), changed)
  const detached = await act('task', { github: null, context, expectedGitHub: moved })
  restore()
  assert.equal(task(detached).github, null)
  assert.equal(task(detached).context, context)
  assert.deepEqual(
    state().unfinished.map((row) => row.id),
    [replacement],
  )
})

test('linked recipient pins reject another worker or stale profile while allowing exact replay and unlink', async (t) => {
  const { act, snapshot, state, tasks } = fixture(t)
  const version = () => snapshot().workers.find((w) => w.id === 'ari').missionVersion
  const reviewed = { github: link, expectedGitHub: state().scope, expectedGitHubOwner: version() }
  const changedOwner = /GitHub task recipient changed/
  assert.ok(reviewed.expectedGitHubOwner)
  await assert.rejects(act('task', { ...reviewed, worker: 'bea' }), changedOwner)
  await act('editWorker', { id: 'ari', name: 'Drew', role: 'Design' })
  await assert.rejects(act('task', reviewed), changedOwner)
  assert.deepEqual(tasks(), [])
  const current = { ...reviewed, expectedGitHubOwner: version(), key: id() }
  const saved = await act('task', current)
  await act('editWorker', { id: 'ari', name: 'Drew', role: 'Review' })
  assert.equal(await act('task', current), saved)
  await act('task', { ...reviewed, github: null })
  assert.deepEqual(
    tasks().map((task) => task.github),
    [link, null],
  )
  assert.ok(tasks().every((task) => !Object.hasOwn(task, 'expectedGitHubOwner')))
})
