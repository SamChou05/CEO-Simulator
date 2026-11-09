import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
  unlinkSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as drain } from 'node:timers/promises'
import { componentAction, componentOrigin } from '../server/component-actions.mjs'
import { operationKinds, validOperation } from '../server/component-contract.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { githubAction } from '../server/github/index.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Real coordinator, Git and durable receipts, no provider or account access.
function fixture(t, demo = false) {
  const cwd = temporaryRepository(t)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Garden', cwd, 'main')
  p.paused = true
  p.demo = demo
  db.save(p)
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: 'model-a',
  })
  const c = new Coordinator(db, client)
  const project = c.projects.find((x) => x.id === p.id)
  const action = (operation, fields = {}) =>
    componentAction(c, { project: p.id, key: id(), operation, ...fields })
  const write = (file, data) => writeFileSync(join(cwd, file), data)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Local',
        '-c',
        'user.email=local@example.org',
        '-c',
        'core.hooksPath=' + devNull,
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull } },
    )
  return { db, c, p: project, action, write, git, cwd }
}

const add = { kind: 'launchAgent', name: 'Quality', role: 'Review changes' }
const read = (path) => ({ kind: 'readFile', path })
const diff = (path) => ({ kind: 'gitDiff', path })
const list = { kind: 'githubIssues' }
const assign = (worker) => ({ kind: 'createTask', worker, title: 'Inspect the update\nReport risks.' })

test('component operations reject authority overrides, ambiguous input and undeclared fields', async (t) => {
  const { action, p } = fixture(t)
  const valid = [read('a/b.js'), diff(''), list, assign('w'), add]
  assert.deepEqual([...valid.map((op) => op.kind), 'api'], operationKinds)
  // The ordinary operation endpoint must never dispatch a generated API.
  await assert.rejects(action({ kind: 'api', id: 'counter', input: {} }), /Invalid component/)
  for (const op of valid) {
    assert.ok(validOperation(op))
    await assert.rejects(action({ ...op, project: p.id }), /Invalid component/)
    await assert.rejects(action(op, { cwd: p.cwd }), /Invalid component/)
    await assert.rejects(action(op, { project: 'missing' }), /Project unavailable/)
  }
  for (const bad of [
    null,
    [],
    { kind: 'shell', command: 'echo' },
    read('/tmp/file'),
    read('../file'),
    read('a/../b'),
    diff('C:\\x'),
    diff('a\u202eb'),
    { ...list, repo: 'other/project' },
    { ...assign('w'), title: '  ' },
    { ...add, role: 'role\ninstructions' },
    { ...add, isolated: false },
    { ...add, name: 'ghp_' + 'x'.repeat(40) },
  ]) {
    assert.equal(validOperation(bad), false)
    await assert.rejects(action(bad), /Invalid component/)
  }
  assert.deepEqual(p.calls, {})
})

test('checkout reads and diffs filter private content, including deletions, links and binary files', async (t) => {
  const { action, write, git, cwd } = fixture(t)
  write('main.txt', 'before\n')
  write('old.txt', 'API_KEY=removedCredential\n')
  write('linked', 'harmless\n')
  write('.gitignore', 'ignored.txt\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  write('main.txt', 'after\n')
  unlinkSync(join(cwd, 'old.txt'))
  unlinkSync(join(cwd, 'linked'))
  symlinkSync('main.txt', join(cwd, 'linked'))
  write('.env', 'private path')
  write('hidden.txt', 'TOKEN=redactedCredential')
  write('binary', Buffer.from([0, 255]))
  write('ignored.txt', 'ignored contents')
  assert.deepEqual(await action(read('main.txt')), { path: 'main.txt', text: 'after\n', truncated: false })
  for (const path of ['.env', '.git/config', 'hidden.txt', 'binary', 'linked', 'ignored.txt', 'old.txt']) {
    await assert.rejects(action(read(path)), /Could not read this file/)
    await assert.rejects(action(diff(path)), /Could not read these changes/)
  }
  const one = await action(diff('main.txt'))
  assert.match(one.diff, /-before\n\+after/)
  assert.equal(one.truncated, false)
  const all = await action({ kind: 'gitDiff' })
  assert.equal(all.diff, one.diff)
  assert.equal(all.truncated, true)
  write('large.txt', '💡"\n'.repeat(10000))
  for (const op of [read('large.txt'), diff('large.txt')]) {
    const value = await action(op)
    assert.ok(JSON.stringify(value).length <= 8000)
    assert.ok((value.text || value.diff).isWellFormed())
    assert.equal(value.truncated, true)
  }
})

test('diff disclosure stays scoped if Git sees a rename or the project disappears', async (t) => {
  const { action, c, write, git } = fixture(t)
  write('first', 'before\n')
  git('add', '.')
  git('commit', '-qm', 'initial')
  write('first', 'after\n')
  c.readers.set('diff', () => ({ diff: 'diff --git a/.env b/first\nrename from .env\nrename to first\n' }))
  await assert.rejects(action(diff('first')), /Could not read these changes/)
  c.readers.set('diff', () => {
    c.projects = []
    return { diff: 'diff --git a/first b/first\n+after' }
  })
  await assert.rejects(action(diff('')), /Could not read these changes/)
})

test('agent and paused assignment use coordinator replay and exact recipient checks', async (t) => {
  const { c, p, db, action } = fixture(t)
  const worker = id()
  const launch = { key: worker, expectedIsolated: false }
  await assert.rejects(action(add), /new agent/)
  await assert.rejects(action(add, { expectedIsolated: true }), /new agent/)
  assert.deepEqual(await action(add, launch), { worker })
  assert.deepEqual(await action(add, launch), { worker })
  await assert.rejects(action({ ...add, name: 'Other' }, launch), /new agent/)
  assert.equal(p.workers.length, 1)
  const [owner] = p.workers
  assert.equal(owner.accountId, 'default')
  assert.equal(owner.receiveDelegation, false)
  assert.equal(owner.instructions, '')
  assert.equal(p.tasks.length, 0)
  const version = () => c.snapshot().projects.find((x) => x.id === p.id).workers[0].missionVersion
  const request = assign(worker)
  const task = id()
  const approve = { key: task, expectedTaskOwner: version() }
  await assert.rejects(action(request), /assignment/)
  await assert.rejects(action(assign(owner.name), approve), /assignment/)
  owner.role = 'Writer'
  await assert.rejects(action(request, approve), /assignment/)
  owner.lead = true
  assert.equal(p.tasks.length, 0)
  approve.expectedTaskOwner = version()
  assert.deepEqual(await action(request, approve), { task, worker })
  assert.deepEqual(await action(request, approve), { task, worker })
  await assert.rejects(action({ ...request, title: 'Different task' }, approve), /assignment/)
  const saved = db.load().find((x) => x.id === p.id)
  assert.equal(saved.workers.length, 1)
  assert.equal(saved.tasks.length, 1)
  assert.equal(saved.tasks[0].title, request.title)
  assert.equal(saved.tasks[0].worker, worker)
  assert.equal(saved.tasks[0].delegation.mode, 'off')
  assert.equal(saved.tasks[0].status, 'queued')
})

test('concurrent retries create one isolated checkout and dispatch one simulated provider turn', async (t) => {
  const { c, p, action, write, git } = fixture(t)
  write('file.txt', 'committed')
  git('add', '.')
  git('commit', '-qm', 'initial')
  write('file.txt', 'work in progress')
  c.worktreeRoot = realpathSync(mkdtempSync(join(tmpdir(), 'relay-component-')))
  t.after(() => rmSync(c.worktreeRoot, { recursive: true, force: true }))
  p.isolated = true
  const threads = []
  const starts = []
  const started = Promise.withResolvers()
  c.client.rpc = async (method, params) => {
    if (method === 'thread/start') {
      threads.push(params)
      return { thread: { id: 'local-thread' } }
    }
    if (method === 'turn/start') {
      starts.push(params)
      started.resolve()
    }
    return { turn: { id: id() } }
  }
  p.paused = false
  const worker = id()
  const launch = () => action(add, { key: worker, expectedIsolated: true })
  assert.deepEqual(await Promise.all([launch(), launch()]), [{ worker }, { worker }])
  assert.equal(p.workers.length, 1)
  const [owner] = p.workers
  assert.ok(owner.cwd.startsWith(c.worktreeRoot + '/'))
  assert.equal(readFileSync(join(owner.cwd, 'file.txt'), 'utf8'), 'committed')
  assert.deepEqual(threads, [])
  assert.deepEqual(starts, [])
  const expectedTaskOwner = c.snapshot().projects.find((x) => x.id === p.id).workers[0].missionVersion
  const key = id()
  const send = () => action(assign(worker), { key, expectedTaskOwner })
  assert.deepEqual(await Promise.all([send(), send()]), [
    { task: key, worker },
    { task: key, worker },
  ])
  await started.promise
  await drain()
  assert.equal(threads.length, 1)
  assert.equal(threads[0].cwd, owner.cwd)
  assert.equal(starts.length, 1)
  assert.equal(starts[0].threadId, 'local-thread')
  assert.ok(!JSON.stringify(starts).includes(expectedTaskOwner))
})

test('GitHub reads use only the project origin and static open query, sending a bounded projection', async (t) => {
  const { c, action, git, p } = fixture(t)
  const repo = 'Example/garden'
  git('remote', 'add', 'origin', 'https://example.org/private')
  await assert.rejects(componentOrigin(c, p.id), /GitHub origin/)
  git('remote', 'set-url', 'origin', 'https://github.com/' + repo + '.git')
  const expectedRepo = await componentOrigin(c, p.id)
  assert.equal(expectedRepo, repo)
  const item = {
    number: 1,
    title: 'Bloom',
    author: { login: 'alice' },
    state: 'OPEN',
    updatedAt: '2026-01-01T12:00:00Z',
    labels: { nodes: [] },
  }
  const page = (nodes) => ({ nodes, pageInfo: { hasNextPage: false } })
  const repository = {
    nameWithOwner: repo,
    issues: page([item, { ...item, number: 2, title: 'TOKEN=badCredential' }]),
    pullRequests: page([
      {
        ...item,
        number: 3,
        title: 'Patch',
        headRefName: 'fix',
        baseRefName: 'main',
        headRefOid: 'a'.repeat(40),
      },
    ]),
  }
  let queries = 0
  const run = async (file, args) => {
    if (file === 'git') return { stdout: git(...args).toString() }
    queries++
    assert.equal(file, 'gh')
    assert.ok(args.includes('owner=Example') && args.includes('repo=garden'))
    const query = args.find((a) => a.startsWith('query='))
    assert.match(query, /\bOPEN\b/)
    assert.doesNotMatch(query, /mutation|\bbody\b/)
    return { stdout: JSON.stringify({ data: { repository } }) }
  }
  c.readers.set('githubList', (p, a) => githubAction(p, a, run))
  await assert.rejects(action(list), /GitHub/)
  git('remote', 'set-url', 'origin', 'https://github.com/Example/other.git')
  await assert.rejects(action(list, { expectedRepo }), /GitHub/)
  assert.equal(queries, 0)
  git('remote', 'set-url', 'origin', 'https://github.com/' + repo + '.git')
  const result = await action(list, { expectedRepo })
  assert.equal(queries, 1)
  assert.equal(result.repo, repo)
  assert.equal(result.truncated, true)
  assert.deepEqual(
    result.items.sort((a, b) => a.number - b.number),
    [
      { kind: 'issue', number: 1, title: 'Bloom', author: 'alice' },
      { kind: 'pr', number: 3, title: 'Patch', author: 'alice' },
    ],
  )
  c.readers.set('githubList', () => {
    throw new Error('sensitive stderr')
  })
  await assert.rejects(
    action(list, { expectedRepo }),
    /^Error: Could not list issues and pull requests\. Check the GitHub origin and gh sign-in\.$/,
  )
})

test('demo reads and writes use local examples only', async (t) => {
  const { action, p } = fixture(t, true)
  assert.match((await action(read('README.md'))).text, /Orbit/)
  assert.match((await action(diff(''))).diff, /diff --git/)
  await assert.rejects(action(list), /GitHub/)
  const { worker } = await action(add, { expectedIsolated: false })
  const { task } = await action(assign(worker))
  assert.equal(p.tasks[0].id, task)
})
