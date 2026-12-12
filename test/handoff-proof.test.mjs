import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { devNull } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { observe, targetIssue, verifyHandoff } from '../server/handoffs.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function repo(t) {
  const cwd = temporaryRepository(t)
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
  const git = (...args) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      encoding: 'utf8',
      env: { ...env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  git('config', 'user.name', 'Fixture')
  git('config', 'user.email', 'fixture@example.invalid')
  git('config', 'core.fileMode', 'true')
  const write = (name, value) => {
    mkdirSync(dirname(join(cwd, name)), { recursive: true })
    writeFileSync(join(cwd, name), value)
  }
  const commit = (title) => {
    git('add', '-A', '--')
    git('commit', '-qm', title)
    return git('rev-parse', 'HEAD')
  }
  const file = (name, value) => {
    write(name, value)
    return commit(name)
  }
  const project = makeProject('Verify', cwd, 'main')
  project.workers = ['producer', 'qa'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  const task = {
    id: 'feature',
    worker: 'producer',
    title: 'Implement',
    status: 'completed',
    deps: [],
    attempts: [],
  }
  project.tasks.push(task)
  const state = (revision) => ({ branch: 'main', revision, dirty: false })
  const record = (base, result, extra = {}) =>
    task.attempts.push({
      id: id(),
      worker: 'producer',
      cwd,
      turn: id(),
      status: 'completed',
      before: state(base),
      after: state(result),
      ...extra,
    })
  const verify = () => verifyHandoff(project, { codeDeps: [task.id] }, cwd)
  return { cwd, project, git, write, commit, file, record, verify }
}

test('an external commit between review turns cannot hide a reverted feature', async (t) => {
  const { git, file, record, verify } = repo(t)
  const base = file('README', 'project')
  const feature = file('api.js', 'implementation')
  const revised = file('README', 'updated by another developer')
  const tests = file('tests.js', 'tests')
  record(base, feature)
  record(revised, tests)
  git('revert', '--no-edit', feature)
  assert.equal(git('status', '--porcelain'), '')
  const proof = await verify()
  assert.match(proof.reason, /gap in checkout evidence/)
  assert.equal(proof.verified, undefined)
})

test('rewriting a prior review commit is rejected even when the original base is still an ancestor', async (t) => {
  const { git, file, record, verify } = repo(t)
  const base = file('README', 'project')
  const feature = file('api.js', 'implementation')
  git('switch', '-qc', 'rewritten', base)
  const tests = file('tests.js', 'tests')
  record(base, feature)
  record(feature, tests)
  assert.match((await verify()).reason, /changed its Git history/)
})

test('a clean retry can still prove a commit, and a later clean review preserves the same evidence', async (t) => {
  const { file, record, verify } = repo(t)
  const base = file('README', 'project')
  const feature = file('app/[name]\tversion\n.txt', 'implementation')
  const tests = file('tests.js', 'tests')
  record(base, base, { status: 'failed' })
  record(base, feature)
  record(feature, tests)
  record(tests, tests)
  assert.deepEqual((await verify()).verified, [{ task: 'feature', revision: tests }])
})

test('an ignored file, dangling link or redirected parent cannot resurrect a deletion', async (t) => {
  const { cwd, git, file, record, write, commit, verify } = repo(t)
  const name = 'old/api.js'
  const base = file(name, 'deprecated')
  rmSync(join(cwd, 'old'), { recursive: true })
  write('.gitignore', 'old\n')
  const revision = commit('remove old API')
  record(base, revision)
  const proof = await verify()
  assert.deepEqual(proof.verified, [{ task: 'feature', revision }])
  write(name, 'ignored old code')
  assert.equal(git('status', '--porcelain'), '')
  assert.match((await verify()).reason, /old\/api.js.*still exists/)
  assert.match(targetIssue(await observe(cwd), proof.target), /still exists/)
  rmSync(join(cwd, name))
  symlinkSync('missing', join(cwd, name))
  assert.match((await verify()).reason, /still exists/)
  rmSync(join(cwd, 'old'), { recursive: true })
  symlinkSync('missing-parent', join(cwd, 'old'))
  assert.match((await verify()).reason, /not a directory/)
  rmSync(join(cwd, 'old'))
  assert.deepEqual((await verify()).verified, proof.verified)
})

test('the checkout must retain the required executable bit even if Git ignores file mode', async (t) => {
  const { cwd, git, file, record, commit, verify } = repo(t)
  const base = file('script', 'run')
  const path = join(cwd, 'script')
  chmodSync(path, 0o755)
  const revision = commit('make executable')
  record(base, revision)
  git('config', 'core.fileMode', 'false')
  const proof = await verify()
  assert.deepEqual(proof.verified, [{ task: 'feature', revision }])
  chmodSync(path, 0o644)
  assert.equal(git('status', '--porcelain'), '')
  assert.match((await verify()).reason, /script.*executable permissions/)
  assert.match(targetIssue(await observe(cwd), proof.target), /executable permissions/)
  chmodSync(path, 0o700)
  assert.deepEqual((await verify()).verified, proof.verified)
})

test('a cherry-pick with an equivalent file transition cannot silently substitute for the required SHA', async (t) => {
  const { git, file, record, verify } = repo(t)
  const base = file('README', 'base')
  const feature = file('api.js', 'implementation')
  record(base, feature)
  git('switch', '-qc', 'consumer', base)
  file('docs', 'unrelated')
  git('cherry-pick', '-x', feature)
  assert.notEqual(git('rev-parse', 'HEAD'), feature)
  assert.match((await verify()).reason, new RegExp('needs commit ' + feature.slice(0, 12)))
})

test('a hidden same-size rewrite while binding invalidates the checkout', async (t) => {
  const { cwd, git, file, record, verify, write } = repo(t)
  const base = file('api', 'original')
  const revision = file('api', 'required')
  record(base, revision)
  const proof = await verify()
  assert.deepEqual(proof.verified, [{ task: 'feature', revision }])
  git('update-index', '--assume-unchanged', 'api')
  await wait(10)
  write('api', 'replaced')
  assert.equal(git('status', '--porcelain'), '')
  assert.match(targetIssue(await observe(cwd), proof.target), /api changed during verification/)
  assert.match((await verify()).reason, /Git skips checking api/)
})

for (const [from, to] of [
  ['entry', 'entry/sub/file'],
  ['entry/sub/file', 'entry'],
]) {
  test('verified file and directory replacement from ' + from + ' to ' + to, async (t) => {
    const { cwd, file, record, verify } = repo(t)
    const base = file(from, 'old')
    rmSync(join(cwd, 'entry'), { recursive: true })
    const revision = file(to, 'new')
    record(base, revision)
    const proof = await verify()
    assert.deepEqual(proof.verified, [{ task: 'feature', revision }])
    assert.equal(targetIssue(await observe(cwd), proof.target), undefined)
  })
}

test('incomplete checkout identity cannot establish a chain across turns', async (t) => {
  const { file, record, verify } = repo(t)
  const base = file('api', 'original')
  const revision = file('api', 'required')
  record(base, revision, { before: { revision: base, dirty: false }, after: { revision, dirty: false } })
  assert.match((await verify()).reason, /incomplete checkout identity/)
})

async function until(check) {
  for (let i = 0; i < 500; i++) {
    if (check()) return
    await wait(10)
  }
  assert.fail('Timed out waiting for ' + check)
}

test('an ignored deletion restored during bind holds QA before charging it, including across restart', async (t) => {
  const { cwd, project, git, file, record, write, commit } = repo(t)
  const base = file('legacy', 'obsolete')
  rmSync(join(cwd, 'legacy'))
  write('.gitignore', 'legacy\n')
  const revision = commit('remove legacy')
  record(base, revision)
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(project)
  let c
  const starts = []
  const restart = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method !== 'turn/start') return {}
      starts.push(args)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client)
    c.bind = async () => {}
    client.emit('ready')
  }
  const act = (type, data) => c.action({ type, project: project.id, key: id(), ...data })
  const task = () => c.projects[0].tasks.find((t) => t.worker === 'qa')
  restart()
  c.bind = async () => write('legacy', 'recreated during bind')
  const key = await act('task', { worker: 'qa', title: 'Verify', deps: ['feature'], codeDeps: ['feature'] })
  await until(() => task()?.waitReason)
  assert.equal(git('status', '--porcelain'), '')
  assert.match(task().waitReason, /still exists/)
  restart()
  assert.equal(task().status, 'waiting')
  assert.equal(task().attempts, undefined)
  assert.equal(starts.length, 0)
  assert.equal(c.snapshot().projects[0].usage.roots.length, 0)
  rmSync(join(cwd, 'legacy'))
  await act('recheck', { task: key })
  await until(() => task().attempts?.at(-1)?.turn)
  assert.equal(starts.length, 1)
  assert.deepEqual(task().attempts[0].verified, [{ task: 'feature', revision }])
  assert.equal(task().attempts[0].before.revision, revision)
  assert.equal(c.snapshot().projects[0].usage.roots[0].total, 1)
})
