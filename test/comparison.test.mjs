import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { changes, diff, inspect } from '../server/git.mjs'

// All history is local to a temporary test repository. No network or model calls.
function fixture(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-compare-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) =>
    execFileSync(
      'git',
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'user.name=Relay Test',
        '-c',
        'user.email=test@example.org',
        '-c',
        'commit.gpgSign=false',
        ...args,
      ],
      { cwd, encoding: 'utf8' },
    ).trim()
  const write = (path, content) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true })
    writeFileSync(join(cwd, path), content)
  }
  const checkpoint = (message) => {
    git('add', '--all')
    git('commit', '-qm', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet', '-b', 'main')
  return { cwd, git, write, checkpoint }
}

test('compare includes committed, staged, unstaged and untracked work since the branch point', async (t) => {
  const { cwd, git, write, checkpoint } = fixture(t)
  write('src/[id].ts', 'baseline\n')
  write('src/old name', 'renamed\n')
  write('gone', 'gone\n')
  const fork = checkpoint('Fork point')
  git('branch', 'topic/deep')
  write('upstream', 'Unrelated upstream change')
  const tip = checkpoint('Upstream only')
  git('update-ref', 'refs/remotes/origin/main', tip)
  git('switch', '-q', 'topic/deep')
  write('src/[id].ts', 'committed\n')
  git('mv', 'src/old name', 'src/new name')
  git('rm', 'gone')
  write('added', 'committed only\n')
  const head = checkpoint('Feature')
  write('src/[id].ts', 'committed\nstaged\n')
  git('add', '--all')
  write('src/[id].ts', 'committed\nstaged\nlocal\n')
  write('untracked', 'other\n')
  const before = readFileSync(join(cwd, '.git/index'))
  const current = await changes(cwd)
  assert.equal(current.files.length, 2)
  assert.ok(current.bases.some((b) => b.kind === 'remote' && b.value === 'refs/remotes/origin/main'))
  assert.ok(current.bases.some((b) => b.kind === 'commit' && b.value === fork))
  const base = 'refs/heads/main'
  const comparison = await changes(cwd, base)
  assert.equal(comparison.revision, head)
  assert.equal(comparison.comparison.revision, fork)
  const files = Object.fromEntries(comparison.files.map((f) => [f.path, f]))
  assert.equal(files.upstream, undefined)
  assert.equal(files['src/new name'].oldPath, 'src/old name')
  assert.equal(files.added.status, 'added')
  assert.equal(files.added.staged || files.added.unstaged, false)
  assert.equal(files.gone.status, 'deleted')
  assert.equal(files.untracked.status, 'untracked')
  const mixed = files['src/[id].ts']
  assert.equal(mixed.staged, true)
  assert.equal(mixed.unstaged, true)
  assert.equal(mixed.additions, 3)
  assert.equal(mixed.deletions, 1)
  assert.match((await diff(cwd, 'src/[id].ts', base)).diff, /-baseline\n\+committed\n\+staged\n\+local/)
  assert.match((await diff(cwd, 'src/new name', base)).diff, /rename from src\/old name/)
  assert.match((await diff(cwd, 'gone', 'refs/remotes/origin/main')).diff, /-gone/)
  assert.match((await diff(cwd, 'untracked', base)).diff, /\+other/)
  assert.equal((await changes(cwd, tip)).files.find((f) => f.path === 'upstream').status, 'deleted')
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), before)
  assert.equal(git('rev-parse', 'HEAD'), head)
})

test('a clean feature branch still exposes its committed changes; local reversions remove net changes', async (t) => {
  const { cwd, git, write, checkpoint } = fixture(t)
  write('app', 'base\n')
  write('gone', 'original\n')
  const base = checkpoint('base')
  git('switch', '-qc', 'feature')
  git('rm', 'gone')
  write('app', 'feature\n')
  checkpoint('change')
  assert.equal((await changes(cwd)).files.length, 0)
  assert.equal((await changes(cwd, 'main')).files.length, 2)
  write('app', 'base\n')
  write('gone', 'new contents\n')
  const report = await changes(cwd, base)
  assert.equal(report.files.length, 1)
  assert.equal(report.files[0].status, 'modified')
  assert.match((await diff(cwd, 'gone', base)).diff, /-original\n\+new contents/)
  write('gone', 'original\n')
  assert.equal((await changes(cwd, base)).files.length, 0)
})

test('comparison rejects unknown revisions, option syntax, noncommits and arbitrary file paths', async (t) => {
  const { cwd, write, git, checkpoint } = fixture(t)
  assert.equal((await inspect(cwd, { evidence: true })).head, undefined)
  await assert.rejects(changes(cwd, 'main'), /committed HEAD/)
  write('file', 'a\n')
  const base = checkpoint('base')
  write('file', 'b\n')
  for (const value of [
    '--stat',
    'refs/heads/missing',
    'HEAD~0',
    'main:file',
    'main...HEAD',
    git('rev-parse', 'HEAD:file'),
    {},
  ]) {
    await assert.rejects(changes(cwd, value))
    await assert.rejects(diff(cwd, 'file', value))
  }
  for (const path of ['.git/config', '../file', '*', '--stat']) await assert.rejects(diff(cwd, path, base))
})

test('recorded commit pairs exclude later commits, index, working files and untracked files', async (t) => {
  const { cwd, git, write, checkpoint } = fixture(t)
  write('auth.ts', 'base\n')
  write('old file', 'renamed\n')
  const before = checkpoint('Before')
  git('mv', 'old file', 'new file')
  write('auth.ts', 'result\n')
  write('new module', 'created\n')
  const after = checkpoint('During run')
  write('auth.ts', 'later commit\n')
  write('after.txt', 'Not part of this run')
  checkpoint('Later')
  write('auth.ts', 'staged\n')
  git('add', 'auth.ts')
  write('auth.ts', 'unstaged\n')
  write('old file', 'untracked re-creation\n')
  const snapshot = readFileSync(join(cwd, '.git/index'))
  const range = await changes(cwd, before, after)
  assert.equal(range.comparison.revision, before)
  assert.equal(range.comparison.target, after)
  assert.deepEqual(
    range.files.map((f) => f.path),
    ['auth.ts', 'new file', 'new module'],
  )
  assert.ok(range.files.every((f) => !f.staged && !f.unstaged))
  assert.equal(range.files[0].additions, 1)
  assert.equal(range.files[0].deletions, 1)
  assert.equal(range.files[1].oldPath, 'old file')
  const patch = await diff(cwd, 'auth.ts', before, after)
  assert.match(patch.diff, /-base\n\+result/)
  assert.doesNotMatch(patch.diff, /staged|later commit/)
  await assert.rejects(diff(cwd, 'old file', before, after))
  await assert.rejects(diff(cwd, 'after.txt', before, after))
  assert.deepEqual((await changes(cwd, before, before)).files, [])
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), snapshot)
  for (const value of ['--stat', 'main', 'HEAD~1', git('rev-parse', 'HEAD:auth.ts'), '0'.repeat(40), {}]) {
    await assert.rejects(changes(cwd, before, value))
    await assert.rejects(diff(cwd, 'auth.ts', value, after))
  }
})
