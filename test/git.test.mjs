import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  writeFileSync,
  readFileSync,
  renameSync,
  symlinkSync,
  existsSync,
  rmSync,
} from 'node:fs'
import { join, dirname, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import { changes, diff, createWorktree } from '../server/git.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id } from '../server/store.mjs'

// Every Git write is confined to this test's temporary repo and worktree root.
function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-git-')))
  const cwd = join(root, 'example repo')
  const worktreeRoot = join(root, 'checkouts')
  mkdirSync(cwd)
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-C',
        cwd,
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Test',
        '-c',
        'user.email=relay@example.org',
        ...args,
      ],
      { encoding: 'utf8' },
    ).trim()
  git('init', '--quiet', '-b', 'main')
  const write = (path, content) => {
    const target = join(cwd, path)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, content)
  }
  const commit = () => {
    git('add', '--all')
    git('commit', '-qm', 'Base', '--no-gpg-sign')
  }
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return { root, cwd, worktreeRoot, git, write, commit }
}

test('status distinguishes staged, working-tree, rename, deletion, and untracked changes without refreshing the index', async (t) => {
  const { cwd, git, write, commit } = fixture(t)
  write('src/[id].tsx', 'one\ntwo\n')
  write('src/i.tsx', 'other\n')
  write('old name', 'rename me\n')
  write('gone', 'deleted\n')
  write('.gitignore', 'ignored\n')
  commit()
  git('mv', 'old name', 'new name')
  git('rm', 'gone')
  write('src/[id].tsx', 'one\ntwo staged\n')
  git('add', 'src/[id].tsx')
  write('src/[id].tsx', 'one\ntwo staged\nthree unstaged\n')
  write('src/i.tsx', 'another change\n')
  write('src/new.ts', 'first\nlast')
  write('ignored', 'not visible')
  const originalIndex = readFileSync(join(cwd, '.git/index'))
  const snapshot = await changes(cwd)
  assert.equal(snapshot.branch, 'main')
  assert.equal(snapshot.files.length, 5)
  const find = (path) => snapshot.files.find((f) => f.path === path)
  const mixed = find('src/[id].tsx')
  assert.equal(mixed.status, 'modified')
  assert.equal(mixed.staged, true)
  assert.equal(mixed.unstaged, true)
  assert.equal(mixed.additions, 2)
  assert.equal(mixed.deletions, 1)
  assert.equal(find('new name').status, 'renamed')
  assert.equal(find('new name').oldPath, 'old name')
  assert.equal(find('gone').status, 'deleted')
  assert.equal(find('gone').deletions, 1)
  assert.equal(find('src/new.ts').status, 'untracked')
  assert.equal(find('src/new.ts').additions, 2)
  const patch = (await diff(cwd, 'src/[id].tsx')).diff
  assert.match(patch, /\+two staged\n\+three unstaged/)
  assert.doesNotMatch(patch, /another change/)
  assert.match((await diff(cwd, 'new name')).diff, /rename from old name/)
  assert.match((await diff(cwd, 'src/new.ts')).diff, /\+first\n\+last\n\\ No newline/)
  for (const path of ['ignored', '../example repo/ignored', '--stat', '.git/config', 'src/*', '/etc/hosts'])
    await assert.rejects(diff(cwd, path))
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), originalIndex)
})

test('empty repo supports staged and untracked files, binary previews and bounded large files', async (t) => {
  const { cwd, worktreeRoot, git, write } = fixture(t)
  assert.deepEqual((await changes(cwd)).files, [])
  await assert.rejects(createWorktree(cwd, 'A', worktreeRoot), /committed HEAD/)
  assert.equal(existsSync(worktreeRoot), false)
  write('a', 'staged\n')
  git('add', 'a')
  write('a', 'staged\nplus\n')
  write('binary', Buffer.from([0, 4, 10, 15]))
  write('large', 'A'.repeat(300000))
  write('many-lines', '\n'.repeat(300000))
  const { files, truncated } = await changes(cwd)
  assert.equal(files.find((x) => x.path === 'a').additions, 2)
  assert.equal(files.find((x) => x.path === 'binary').binary, true)
  assert.equal(truncated, true)
  assert.match((await diff(cwd, 'a')).diff, /\+staged\n\+plus/)
  assert.equal((await diff(cwd, 'binary')).binary, true)
  assert.equal((await diff(cwd, 'large')).truncated, true)
  assert.equal((await diff(cwd, 'many-lines')).truncated, true)
})

test('inspecting an untracked symlink never reads the destination', async (t) => {
  const { root, cwd } = fixture(t)
  writeFileSync(join(root, 'outside'), 'private value')
  symlinkSync(join(root, 'outside'), join(cwd, 'link'))
  const result = await diff(cwd, 'link')
  assert.match(result.diff, /120000/)
  assert.doesNotMatch(result.diff, /private value/)
})

async function until(check) {
  const deadline = Date.now() + 5000
  while (!check()) {
    assert.ok(Date.now() < deadline, 'Expected worker state')
    await wait(10)
  }
}
async function workspace(t) {
  const fixtureData = fixture(t)
  const { cwd, worktreeRoot, write, commit } = fixtureData
  write('src/index.js', 'baseline\n')
  commit()
  write('src/index.js', 'not committed\n')
  const db = new Store(':memory:')
  t.after(() => db.close())
  const client = new EventEmitter()
  client.online = true
  client.signedIn = true
  const calls = []
  client.rpc = async (method, params) => {
    calls.push({ method, params })
    if (['thread/start', 'thread/fork', 'thread/resume'].includes(method))
      return { thread: { id: params.threadId && method === 'thread/resume' ? params.threadId : id() } }
    if (method === 'turn/start') return { turn: { id: id() } }
    return {}
  }
  const replies = []
  client.answer = (key, result) => replies.push({ key, result })
  const c = new Coordinator(db, client, () => {}, { worktreeRoot })
  const project = await c.action({ type: 'open', cwd, key: id() })
  const p = c.projects.find((x) => x.id === project)
  const action = (type, data = {}) => c.action({ type, key: id(), project, ...data })
  const finish = (w) =>
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId: w.codex, turn: { id: w.run.turn, status: 'completed' } },
    })
  return { ...fixtureData, db, c, p, client, calls, action, finish, replies }
}

test('isolated worker and its fork share a persistent worktree, but never the project checkout', async (t) => {
  const { cwd, worktreeRoot, p, action, calls, finish, git } = await workspace(t)
  const shared = await action('worker', { name: 'A', role: 'Planner' })
  const isolated = await action('worker', { name: 'B ../../ spaces', role: 'Coder', isolated: true })
  const [a, b] = p.workers
  assert.equal(dirname(dirname(b.cwd)), worktreeRoot)
  assert.equal(basename(b.cwd), basename(cwd))
  assert.equal(b.branch, 'codex/' + basename(dirname(b.cwd)))
  assert.equal(git('rev-parse', b.branch), git('rev-parse', 'HEAD'))
  assert.equal(readFileSync(join(b.cwd, 'src/index.js'), 'utf8'), 'baseline\n')
  assert.equal((await action('changes', { worker: isolated })).files.length, 0)
  writeFileSync(join(b.cwd, 'src/index.js'), 'isolated change\n')
  assert.match((await action('diff', { worker: isolated, path: 'src/index.js' })).diff, /isolated change/)
  assert.doesNotMatch(
    (await action('diff', { worker: shared, path: 'src/index.js' })).diff,
    /isolated change/,
  )
  await action('task', { worker: shared, title: 'Main', files: 'src/' })
  await action('task', { worker: isolated, title: 'Separate', files: 'src/index.js' })
  await until(() => a.run?.turn && b.run?.turn)
  assert.equal(p.issues.length, 0)
  assert.equal(
    calls.find((x) => x.method === 'turn/start' && x.params.threadId === b.codex).params.cwd,
    b.cwd,
  )
  assert.equal(calls.filter((x) => x.method === 'thread/start').at(-1).params.cwd, b.cwd)
  const fork = await action('worker', { name: 'C', role: 'Reviewer', fork: isolated })
  assert.equal(calls.find((x) => x.method === 'thread/fork').params.cwd, b.cwd)
  assert.equal(p.workers[2].cwd, b.cwd)
  await action('task', { worker: fork, title: 'Conflicting', files: 'src/index.js' })
  assert.equal(p.issues[0].kind, 'overlap')
  await action('cancel', { id: p.tasks.at(-1).id })
  finish(a)
  finish(b)
  await action('archive', { id: isolated })
  assert.ok(existsSync(join(b.cwd, 'src/index.js')))
  assert.equal(readFileSync(join(cwd, 'src/index.js'), 'utf8'), 'not committed\n')
})

test('lead-created worktrees honor project defaults, reserve capacity and include checkout context', async (t) => {
  const { client, p, action, replies, calls, finish } = await workspace(t)
  const lead = await action('worker', { name: 'A', role: 'Planner', lead: true })
  await action('limits', { workerLimit: 2, isolated: true })
  await action('task', { worker: lead, title: 'Plan' })
  const a = p.workers[0]
  await until(() => a.run?.turn)
  const request = (to, key) =>
    client.emit('request', {
      id: key,
      method: 'item/tool/call',
      params: {
        threadId: a.codex,
        turnId: a.run.turn,
        tool: 'relay_delegate',
        callId: key,
        arguments: { to, role: 'Coder', goal: 'Write tests', context: 'Sessions', expected: 'Green suite' },
      },
    })
  request('B', 'first')
  request('C', 'second')
  await until(() => replies.length === 2)
  assert.equal(replies.find((x) => x.key === 'first').result.success, true)
  assert.equal(replies.find((x) => x.key === 'second').result.success, false)
  assert.equal(p.workers.length, 2)
  const b = p.workers[1]
  await until(() => b.run?.turn)
  assert.ok(b.cwd)
  finish(a)
  finish(b)
  await until(() => a.run?.turn)
  const review = calls.filter((x) => x.method === 'turn/start').at(-1)
  assert.ok(JSON.stringify(review.params.additionalContext).includes(b.branch))
  assert.equal(review.params.cwd, p.cwd)
})

test('the demo exposes example patches without consulting Git or saving patch contents', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const c = new Coordinator(db, new EventEmitter())
  const p = c.projects[0]
  const read = (type, data = {}) => c.action({ type, key: id(), project: p.id, ...data })
  const { files } = await read('changes', { worker: p.workers[0].id })
  assert.ok(files.length >= 2)
  for (const f of files) assert.match((await read('diff', { path: f.path })).diff, /^diff --git/)
  assert.deepEqual(p.calls, {})
  await assert.rejects(read('diff', { path: '../README.md' }))
})

test('status and previews suppress user-configured external Git helpers', async (t) => {
  const { cwd, write, git, commit } = fixture(t)
  write('app.txt', 'base\n')
  commit()
  write('.gitattributes', 'app.txt filter=preview diff=preview\n')
  git('config', 'filter.preview.clean', 'touch helper-ran; cat')
  git('config', 'filter.preview.required', 'true')
  git('config', 'diff.preview.textconv', 'touch helper-ran; cat')
  git('config', 'diff.external', 'touch helper-ran')
  write('app.txt', 'new\n')
  assert.equal((await changes(cwd)).files.find((x) => x.path === 'app.txt').additions, 1)
  assert.match((await diff(cwd, 'app.txt')).diff, /\+new/)
  assert.equal(existsSync(join(cwd, 'helper-ran')), false)
})

test('status represents unmerged paths and preserves the conflict markers for review', async (t) => {
  const { cwd, git, write, commit } = fixture(t)
  write('app.txt', 'base\n')
  commit()
  git('checkout', '-qb', 'feature')
  write('app.txt', 'other\n')
  commit()
  git('checkout', '-q', 'main')
  write('app.txt', 'here\n')
  commit()
  assert.throws(() => git('merge', 'feature'))
  const { files } = await changes(cwd)
  assert.equal(files[0].status, 'conflict')
  assert.equal(files[0].path, 'app.txt')
  assert.match((await diff(cwd, 'app.txt')).diff, /<<<<<<< HEAD/)
})

test('a deleted index entry recreated on disk compares HEAD with the actual file', async (t) => {
  const { cwd, git, write, commit } = fixture(t)
  write('file', 'old\n')
  commit()
  git('rm', 'file')
  write('file', 'new\n')
  const { files } = await changes(cwd)
  assert.equal(files.length, 1)
  assert.equal(files[0].staged, true)
  assert.equal(files[0].unstaged, true)
  assert.equal(files[0].additions, 1)
  assert.equal(files[0].deletions, 1)
  const patch = (await diff(cwd, 'file')).diff
  assert.match(patch, /--- a\/file\n\+\+\+ b\/file/)
  assert.match(patch, /-old\n\+new/)
})

test('dispatch refreshes the project, fork and isolated branch labels before building context', async (t) => {
  const { db, c, p, git, calls, action, finish } = await workspace(t)
  const shared = await action('worker', { name: 'Shared', role: 'Planner' })
  const isolated = await action('worker', { name: 'Separate', role: 'Tester', isolated: true })
  await action('worker', { name: 'Fork', role: 'Verifier', fork: isolated })
  const [a, b] = p.workers
  await action('chat', { worker: shared, text: 'Initial plan' })
  await until(() => a.run?.turn)
  finish(a)
  git('switch', '--quiet', '-c', 'revised')
  git('-C', b.cwd, 'switch', '--quiet', '-c', 'another')
  await action('chat', { worker: shared, text: 'Update the plan' })
  await until(() => a.run?.turn)
  const project = c.snapshot().projects.find((x) => x.id === p.id)
  assert.equal(project.branch, 'revised')
  assert.equal(project.workers[1].branch, 'another')
  assert.equal(project.workers[2].branch, 'another')
  assert.equal(db.load().find((x) => x.id === p.id).branch, 'revised')
  assert.equal(calls.filter((x) => x.method === 'thread/start').length, 1)
  const input = JSON.stringify(calls.filter((x) => x.method === 'turn/start').at(-1).params.additionalContext)
  assert.match(input, /shared checkout revised/)
  assert.match(input, /isolated branch another/)
  git('-C', b.cwd, 'switch', '--quiet', '--detach')
  await action('chat', { worker: isolated, text: 'Check detached code' })
  await until(() => b.run?.turn)
  assert.equal(b.branch, git('rev-parse', 'HEAD').slice(0, 8))
})

test('missing or replaced checkouts stop dispatch even when the Codex thread is already loaded', async (t) => {
  const { root, cwd, p, calls, action, finish } = await workspace(t)
  const shared = await action('worker', { name: 'Shared', role: 'Reviewer' })
  await action('chat', { worker: shared, text: 'Inspect work' })
  await until(() => p.workers[0].run?.turn)
  finish(p.workers[0])
  renameSync(cwd, join(root, 'moved'))
  await action('chat', { worker: shared, text: 'Never dispatch' })
  await until(() => p.issues.length)
  assert.equal(p.tasks[1].status, 'failed')
  assert.match(p.issues[0].reason, /checkout is missing/)
  assert.equal(calls.filter((x) => x.method === 'turn/start').length, 1)
  mkdirSync(cwd)
  await action('resolve', { id: p.issues[0].id, answer: 'Resume' })
  await until(() => p.issues.length === 2)
  assert.equal(calls.filter((x) => x.method === 'thread/resume').length, 0)
  assert.equal(calls.filter((x) => x.method === 'turn/start').length, 1)
})

test('an isolated worker cannot dispatch in an unrelated repository that replaces its worktree', async (t) => {
  const { root, p, calls, action } = await workspace(t)
  const worker = await action('worker', { name: 'Tester', role: 'Review', isolated: true })
  const cwd = p.workers[0].cwd
  renameSync(cwd, join(root, 'old-checkout'))
  mkdirSync(cwd)
  execFileSync('git', ['init', '--quiet', '-b', 'unrelated'], { cwd })
  await action('chat', { worker, text: 'Blocked assignment' })
  await until(() => p.issues.length)
  assert.equal(p.tasks[0].status, 'failed')
  assert.equal(calls.length, 0)
})
