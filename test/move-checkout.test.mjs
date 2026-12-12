import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const source = temporaryRepository(t)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-move-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'release checkout')
  const identity = ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid']
  const git = (cwd, ...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...identity, ...args], {
      cwd,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  const commit = (cwd, title) => {
    git(cwd, 'commit', '--allow-empty', '-qm', title)
    return git(cwd, 'rev-parse', 'HEAD')
  }
  commit(source, 'Base')
  git(source, 'worktree', 'add', '-q', '-b', 'codex/release', target)
  const recorded = { branch: 'main', revision: commit(source, 'At interruption'), dirty: false }
  const seed = makeProject('Release', source, 'main')
  seed.workers = [
    { id: 'A', name: 'Ada', chat: [] },
    { id: 'B', name: 'Bea', cwd: target, branch: 'codex/release', chat: [] },
  ]
  const stopped = { worker: 'A', status: 'interrupted' }
  const last = { ...stopped, id: 'last', cwd: source, startedAt: 2, endedAt: 3, after: recorded }
  seed.tasks.push({ ...stopped, id: 'docs', title: 'Update docs', deps: [], attempts: [last], at: 1 })
  const db = new Store(':memory:')
  db.save(seed)
  const client = Object.assign(new EventEmitter(), { online: false, signedIn: false, rpc: t.mock.fn() })
  const c = new Coordinator(db, client)
  const [p] = c.projects
  const [task] = p.tasks
  const attempt = task.attempts.at(-1)
  const request = () => {
    const [view] = c.snapshot().projects
    return {
      task: task.id,
      attempt: attempt.id,
      worker: 'B',
      expectedWorker: 'A',
      expectedOwner: view.workers[1].missionVersion,
      expectedAssignmentVersion: view.tasks[0].assignmentVersion,
    }
  }
  const read = (fields = request()) =>
    c.action({ type: 'readMoveCheckout', project: p.id, key: id(), ...fields })
  const saved = db.load()
  t.after(() => {
    try {
      assert.deepEqual(db.load(), saved)
      assert.deepEqual(db.history(p), [])
      assert.equal(client.rpc.mock.callCount(), 0)
    } finally {
      db.close()
    }
  })
  return { p, task, attempt, request, read, source, target, git, commit, recorded }
}

test('checkout review distinguishes the recorded commit from later work without changing either checkout', async (t) => {
  const { p, request, read, source, target, git, commit, recorded } = fixture(t)
  const before = structuredClone(p)
  const from = commit(source, 'Later source change')
  const to = commit(target, 'Independent release change')
  writeFileSync(join(source, 'local.txt'), 'private source')
  writeFileSync(join(target, 'draft.txt'), 'private target')
  const pins = request()
  const start = Date.now()
  const result = await read(pins)
  assert.ok(
    Number.isSafeInteger(result.observedAt) && result.observedAt >= start && result.observedAt <= Date.now(),
  )
  assert.deepEqual(result, {
    ...pins,
    observedAt: result.observedAt,
    source: { branch: 'main', revision: from, dirty: true },
    target: { branch: 'codex/release', revision: to, dirty: true },
    recorded,
    recordedInTarget: 'missing',
    sourceInTarget: 'missing',
  })
  for (const [cwd, revision, file] of [
    [source, from, 'local.txt'],
    [target, to, 'draft.txt'],
  ]) {
    assert.equal(git(cwd, 'rev-parse', 'HEAD'), revision)
    assert.equal(git(cwd, 'status', '--porcelain'), '?? ' + file)
  }
  git(target, 'merge', '-q', '--no-edit', recorded.revision)
  const partial = await read(pins)
  assert.equal(partial.recordedInTarget, 'included')
  assert.equal(partial.sourceInTarget, 'missing')
  git(target, 'merge', '-q', '--no-edit', from)
  const integrated = await read(pins)
  assert.equal(integrated.sourceInTarget, 'included')
  assert.equal(integrated.target.revision, git(target, 'rev-parse', 'HEAD'))
  assert.deepEqual(p, before)
})

test('a failed attempt without a complete observation cannot claim a recorded commit', async (t) => {
  const { task, attempt, recorded, read } = fixture(t)
  task.status = attempt.status = 'failed'
  for (const after of [
    undefined,
    { error: 'No final observation' },
    { ...recorded, revision: recorded.revision.slice(0, 12) },
    { ...recorded, revision: 'a'.repeat(48) },
    { ...recorded, branch: '' },
    { ...recorded, dirty: 'false' },
  ]) {
    attempt.after = after
    const result = await read()
    assert.equal(result.recorded, undefined)
    assert.equal(result.recordedInTarget, 'unknown')
    assert.equal(result.sourceInTarget, 'missing')
  }
  // A complete SHA-256 observation can survive even when its commit is unavailable.
  attempt.after = { ...recorded, revision: 'a'.repeat(64) }
  const result = await read()
  assert.deepEqual(result.recorded, attempt.after)
  assert.equal(result.recordedInTarget, 'unknown')
})

test('checkout review rejects stale identities, forged paths and unrelated repositories', async (t) => {
  const { p, task, attempt, request, read, commit, source, target } = fixture(t)
  const pins = request()
  for (const patch of [
    { expectedWorker: 'B' },
    { worker: 'Bea' },
    { attempt: 'previous' },
    { cwd: target },
    { expectedAssignmentVersion: 'old' },
    { expectedOwner: 'old' },
  ])
    await assert.rejects(read({ ...pins, ...patch }))
  const [from, to] = p.workers
  // A selection can go stale while Git reads the two worktrees.
  const pending = read(pins)
  to.name = 'Changed during comparison'
  await assert.rejects(pending, /changed/i)
  to.name = 'Bea'
  for (const [object, key, value] of [
    [from, 'run', { task: task.id, key: 'retry' }],
    [task, 'planOnly', true],
    [p, 'demo', true],
    [attempt, 'cwd', target],
    [attempt, 'worker', to.id],
    [attempt, 'status', 'failed'],
    [to, 'archived', true],
    [to, 'cwd', source],
  ]) {
    const original = object[key]
    object[key] = value
    await assert.rejects(read(), key)
    object[key] = original
  }
  to.cwd = join(target, 'subfolder')
  mkdirSync(to.cwd)
  await assert.rejects(read())
  to.cwd = temporaryRepository(t)
  commit(to.cwd, 'Different repository')
  await assert.rejects(read())
})
