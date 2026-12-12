import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { githubRef } from '../server/github/ref.mjs'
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

test('Coordinator persists a task link across context edits and only allows removing it', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Garden', '/fixture', 'main')
  project.paused = true
  project.workers.push({ id: 'ari', name: 'Ari', chat: [] })
  store.save(project)
  const restore = () => new Coordinator(store, new EventEmitter())
  let coordinator = restore()
  const act = (type, data) =>
    coordinator.action({ type, key: id(), project: project.id, worker: 'ari', title: 'Check focus', ...data })
  const tasks = () => coordinator.snapshot().projects[0].tasks
  const task = (key) => tasks().find((row) => row.id === key)
  const context = 'GitHub pull request #7 · Open\nhttps://github.com/' + link.repo + '/pull/7'

  await assert.rejects(act('task', { github: { ...link, number: 0 } }), /Invalid GitHub reference/)
  assert.equal(tasks().length, 0)
  const plain = await act('task', { context })
  const linked = await act('task', { context, github: { ...link, body: 'private' } })
  coordinator = restore()
  assert.equal(task(plain).github, null)
  assert.deepEqual(task(linked).github, link)

  await act('editTask', { id: linked, context: 'No source text' })
  coordinator = restore()
  assert.equal(task(linked).context, 'No source text')
  assert.deepEqual(task(linked).github, link)
  for (const change of [{ repo: 'fork/relay.UI_v2' }, { kind: 'issue' }, { number: 8 }])
    await assert.rejects(act('editTask', { id: linked, github: { ...link, ...change } }), /GitHub link/)
  assert.deepEqual(task(linked).github, link)
  assert.equal(task(linked).context, 'No source text')

  await act('editTask', { id: linked, context, github: null })
  coordinator = restore()
  assert.equal(task(linked).context, context)
  assert.equal(task(linked).github, null)
  await assert.rejects(act('editTask', { id: linked, github: link }), /GitHub link/)
  assert.ok(tasks().every((row) => row.status === 'queued' && row.github === null))
})
