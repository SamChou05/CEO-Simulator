import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { checkCheckout } from '../server/checks/checkout.mjs'

test.before((t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'relay-check-home-')))
  for (const key of ['HOME', 'XDG_CONFIG_HOME']) {
    const previous = process.env[key]
    process.env[key] = home
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }
  t.after(() => rmSync(home, { recursive: true, force: true }))
})

// Populate only this temporary repository from literal objects. No user
// configuration, hooks, staging commands or network remotes are involved.
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-checkout-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = join(dir, 'main repo')
  mkdirSync(root)
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      input,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull },
    }).trim()
  git(['init', '--quiet', '--template=', '-b', 'main'])
  const blob = (text) => git(['hash-object', '-w', '--stdin'], text)
  const ignore = blob('.env\nnode_modules/\n')
  const link = blob('../outside')
  function version(text, message = 'Fixture') {
    const tree = git(
      ['mktree'],
      [
        '100644 blob ' + ignore + '\t.gitignore\n',
        '120000 blob ' + link + '\tlink\n',
        '100644 blob ' + blob(text) + '\ttracked\n',
      ].join(''),
    )
    const actor = 'Fixture <fixture@example.invalid> 1700000000 +0000'
    return git(
      ['hash-object', '-w', '-t', 'commit', '--stdin'],
      `tree ${tree}\nauthor ${actor}\ncommitter ${actor}\n\n${message}\n`,
    )
  }
  const revision = version('initial')
  git(['update-ref', 'refs/heads/main', revision])
  git(['read-tree', '--reset', '-u', revision])
  return { dir, root, git, revision, version, read: () => checkCheckout(root, root) }
}

test('checkout evidence is stable for a clean branch, ignored files and tracked symlinks', async (t) => {
  const { dir, root, git, revision, version, read } = fixture(t)
  const proof = await read()
  assert.equal(proof.cwd, root)
  assert.equal(proof.branch, 'main')
  assert.equal(proof.revision, revision)
  assert.match(proof.identity, /^[0-9a-f]{64}$/)
  writeFileSync(join(root, '.env'), 'fixture')
  mkdirSync(join(root, 'node_modules'))
  writeFileSync(join(root, 'node_modules', 'generated'), 'ignored')
  writeFileSync(join(dir, 'outside'), 'outside the checkout')
  assert.deepEqual(await read(), proof)
  const next = version('updated')
  git(['read-tree', '--reset', '-u', next])
  git(['update-ref', 'refs/heads/main', next])
  assert.equal((await read()).revision, next)
})

test('checkout evidence changes after a home change or replacement at the same path', async (t) => {
  const { dir, root, read } = fixture(t)
  const original = await read()
  const home = process.env.HOME
  const other = join(dir, 'second home')
  mkdirSync(other)
  try {
    process.env.HOME = other
    assert.notEqual((await read()).identity, original.identity)
  } finally {
    process.env.HOME = home
  }
  const old = join(dir, 'previous')
  renameSync(root, old)
  cpSync(old, root, { recursive: true, verbatimSymlinks: true })
  assert.notEqual((await read()).identity, original.identity)
})

test('a replacement ref invalidates evidence even if its tree matches the original', async (t) => {
  const { git, revision, version, read } = fixture(t)
  git(['update-ref', 'refs/replace/' + revision, version('initial', 'Replacement')])
  assert.equal(git(['status', '--porcelain']), '')
  await assert.rejects(read(), /replacement objects/)
})

test('checkout proof uses the exact local branch and rejects detached, unborn and indirect HEADs', async (t) => {
  const { git, revision, version, read } = fixture(t)
  const name = revision.slice(0, 8)
  git(['update-ref', 'refs/tags/' + name, version('tag')])
  git(['update-ref', 'refs/heads/' + name, revision])
  git(['symbolic-ref', 'HEAD', 'refs/heads/' + name])
  const proof = await read()
  assert.equal(proof.branch, name)
  assert.equal(proof.revision, revision)
  git(['update-ref', '--no-deref', 'HEAD', revision])
  await assert.rejects(read(), /branch/, 'detached HEAD with the same display name')
  git(['update-ref', 'refs/heads/(detached)', revision])
  git(['symbolic-ref', 'HEAD', 'refs/heads/(detached)'])
  assert.equal((await read()).branch, '(detached)')
  git(['symbolic-ref', 'HEAD', 'refs/heads/unborn'])
  await assert.rejects(read(), /committed HEAD/, 'unborn branch')
  git(['symbolic-ref', 'refs/heads/alias', 'refs/heads/main'])
  git(['symbolic-ref', 'HEAD', 'refs/heads/alias'])
  await assert.rejects(read(), /indirect/, 'symbolic HEAD chain')
})

test('untracked, unstaged and index-only changes each invalidate checkout evidence', async (t) => {
  const { root, git, version, read } = fixture(t)
  git(['config', 'status.showUntrackedFiles', 'no'])
  const extra = join(root, 'extra')
  writeFileSync(extra, 'untracked')
  await assert.rejects(read(), /untracked/, 'untracked file')
  rmSync(extra)
  writeFileSync(join(root, 'tracked'), 'modified')
  await assert.rejects(read(), /unstaged/, 'working tree edit')
  git(['read-tree', '--reset', '-u', version('different')])
  assert.equal(git(['status', '--porcelain']), 'M  tracked')
  await assert.rejects(read(), /staged/, 'index-only change')
})

test('index flags cannot hide changed files behind a clean Git status', async (t) => {
  const { root, git, read } = fixture(t)
  for (const flag of ['skip-worktree', 'assume-unchanged']) {
    git(['update-index', '--' + flag, 'tracked'])
    writeFileSync(join(root, 'tracked'), 'hidden edit')
    assert.equal(git(['status', '--porcelain']), '')
    await assert.rejects(read(), new RegExp(flag))
    writeFileSync(join(root, 'tracked'), 'initial')
    git(['update-index', '--no-' + flag, 'tracked'])
  }
  await read()
})

test('in-progress Git operations block checkout evidence even on a clean tree', async (t) => {
  const { root, revision, read } = fixture(t)
  for (const marker of [
    'MERGE_HEAD',
    'CHERRY_PICK_HEAD',
    'REVERT_HEAD',
    'rebase-merge',
    'rebase-apply',
    'sequencer',
    'BISECT_START',
    'index.lock',
    'HEAD.lock',
    'refs/heads/main.lock',
    'packed-refs.lock',
  ]) {
    const path = join(root, '.git', marker)
    if (marker.startsWith('rebase-') || marker === 'sequencer') mkdirSync(path)
    else writeFileSync(path, revision + '\n')
    await assert.rejects(read(), /Git operation/, marker)
    rmSync(path, { recursive: true })
  }
  await read()
})

test('requires a registered worktree and canonical project and checkout paths', async (t) => {
  const { dir, root, git, revision } = fixture(t)
  const linked = join(dir, 'linked')
  git(['worktree', 'add', '-q', '-b', 'codex/check', linked])
  const proof = await checkCheckout(root, linked)
  assert.equal(proof.cwd, linked)
  assert.equal(proof.branch, 'codex/check')
  assert.equal(proof.revision, revision)
  assert.notEqual(proof.identity, (await checkCheckout(root, root)).identity)
  assert.equal((await checkCheckout(linked, linked)).branch, 'codex/check')
  assert.equal((await checkCheckout(linked, root)).branch, 'main')
  const alias = join(dir, 'alias')
  symlinkSync(linked, alias)
  await assert.rejects(checkCheckout(root, alias), Error)
  const copy = join(dir, 'copy')
  cpSync(linked, copy, { recursive: true, verbatimSymlinks: true })
  await assert.rejects(checkCheckout(root, copy), Error)
  await assert.rejects(checkCheckout(root, fixture(t).root), Error)
  const metadata = join(linked, '.git')
  const original = readFileSync(metadata)
  writeFileSync(metadata, 'gitdir: ' + join(root, '.git') + '\n')
  await assert.rejects(
    checkCheckout(root, linked),
    Error,
    'linked checkout points at the shared Git directory',
  )
  writeFileSync(metadata, original)
  renameSync(linked, join(dir, 'moved'))
  await assert.rejects(checkCheckout(root, linked), Error)
})

test('only the selected worktree must be clean and free of Git operations', async (t) => {
  const { dir, root, git, revision } = fixture(t)
  const linked = join(dir, 'qa')
  git(['worktree', 'add', '-q', '-b', 'qa', linked])
  const proof = await checkCheckout(root, linked)
  writeFileSync(join(root, 'tracked'), 'unrelated root edit')
  assert.deepEqual(await checkCheckout(root, linked), proof)
  const admin = readFileSync(join(linked, '.git'), 'utf8').slice('gitdir: '.length).trimEnd()
  writeFileSync(join(admin, 'MERGE_HEAD'), revision + '\n')
  await assert.rejects(checkCheckout(root, linked), /Git operation/)
})

test('symlinked checkout metadata is rejected even when its contents are unchanged', async (t) => {
  const { dir, root, read } = fixture(t)
  for (const file of [
    '.git/index',
    '.git/HEAD',
    '.git/config',
    '.git/refs/heads/main',
    '.git/refs',
    '.git',
  ]) {
    const path = join(root, file)
    const target = join(dir, 'metadata')
    renameSync(path, target)
    symlinkSync(target, path)
    await assert.rejects(read(), Error, file)
    rmSync(path)
    renameSync(target, path)
  }
  await read()
})

test('packed branches remain valid unless the packed refs file redirects to another path', async (t) => {
  const { dir, root, revision, read } = fixture(t)
  const original = await read()
  const packed = join(root, '.git/packed-refs')
  writeFileSync(packed, revision + ' refs/heads/main\n')
  rmSync(join(root, '.git/refs/heads/main'))
  assert.deepEqual(await read(), original)
  const outside = join(dir, 'external-refs')
  renameSync(packed, outside)
  symlinkSync(outside, packed)
  await assert.rejects(read(), Error)
})
