import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { devNull, tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { compareCheckouts } from '../server/move-checkout-git.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Build a three-commit graph entirely from local, empty-tree objects.
function fixture(t) {
  const root = temporaryRepository(t)
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'relay-history-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const target = join(dir, 'receiver')
  const git = (args, input) =>
    execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd: root,
      encoding: 'utf8',
      input,
      env: { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' },
    }).trim()
  const tree = git(['mktree'], '')
  const actor = 'Fixture <fixture@example.invalid> 1700000000 +0000'
  function version(parent) {
    const previous = parent ? 'parent ' + parent + '\n' : ''
    return git(
      ['hash-object', '-w', '-t', 'commit', '--stdin'],
      `tree ${tree}\n${previous}author ${actor}\ncommitter ${actor}\n\nFixture\n`,
    )
  }
  const first = version()
  const middle = version(first)
  const last = version(middle)
  git(['update-ref', 'refs/heads/main', first])
  git(['worktree', 'add', '-q', '-b', 'codex/receiver', target, last])
  const read = (revision) => compareCheckouts(root, root, target, { branch: 'main', revision, dirty: false })
  return { read, root, tree, middle, last }
}

test('unknown or non-commit recorded objects do not invalidate current checkout ancestry', async (t) => {
  const { read, tree } = fixture(t)
  for (const revision of ['f'.repeat(tree.length), tree]) {
    const result = await read(revision)
    assert.equal(result.recordedInTarget, 'unknown')
    assert.equal(result.sourceInTarget, 'included')
  }
})

test('a shallow boundary preserves visible ancestors and makes hidden history inconclusive', async (t) => {
  const { read, root, middle } = fixture(t)
  writeFileSync(join(root, '.git', 'shallow'), middle + '\n')
  const result = await read(middle)
  assert.equal(result.recordedInTarget, 'included')
  assert.equal(result.sourceInTarget, 'unknown')
})

test('a linked receiver cannot use legacy grafts to rewrite ancestry', async (t) => {
  const { read, root, middle, last } = fixture(t)
  const info = join(root, '.git', 'info')
  mkdirSync(info, { recursive: true })
  writeFileSync(join(info, 'grafts'), last + '\n')
  await assert.rejects(read(middle), /Could not verify both project checkouts/)
})
