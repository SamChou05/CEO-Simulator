import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { changes as readChanges, diff as readDiff } from '../server/git.mjs'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/GitJump.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { canJump, jumpPanel, validLines, matchesLine } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

const owner = { id: 'qa', cwd: '/fixture/isolated', branch: 'feature/test' }
const project = { id: 'p', cwd: '/fixture/shop', branch: 'main', workers: [owner] }
const path = 'src/app.ts'
const file = { path, status: 'modified', staged: false, unstaged: true, additions: 2, deletions: 1 }
const revision = 'a'.repeat(40)
const base = 'b'.repeat(40)
const comparison = { kind: 'commit', name: base.slice(0, 8), revision: base }
const changes = { cwd: owner.cwd, branch: owner.branch, revision, files: [file], truncated: false }
const checkoutId = 'q'.repeat(43)
const entry = { path, untracked: false }
const line = { after: 2, text: 'new' }
const diff =
  [
    'diff --git a/src/app.ts b/src/app.ts',
    'index 4a317cc..9af3aed 100644',
    '--- a/src/app.ts',
    '+++ b/src/app.ts',
    '@@ -1,3 +1,4 @@',
    ' first',
    '-old',
    '+new',
    '+more',
    ' last',
  ].join('\n') + '\n'
const patch = { diff, binary: false, truncated: false }

test('reliable unified rows require one complete file and correct counts on both sides', () => {
  assert.equal(validLines(patch), true)
  assert.equal(
    validLines({ diff: diff + '@@ -15 +16 @@ function run()\n-old\n+new\n\\ No newline at end of file\n' }),
    true,
  )
  for (const invalid of [
    diff + diff,
    diff.replace('+++ b/src/app.ts', '+++ /dev/null'),
    diff.slice(0, diff.indexOf('@@')) + '@@ -1,2 +0,0 @@\n-first\n-old\n',
    diff.replace('100644', '120000'),
    diff.replace('-1,3', '-1,2'),
    diff.replace('+1,4', '+1,5'),
    diff.replace('+1,4', '+8,4'),
    diff.replace(' last\n', ''),
    diff.replace('+more', '?more'),
    diff.replace('@@ -1,3 +1,4 @@', '@@@ -1,3 -1,3 +1,4 @@@'),
    diff.replace('+new', '+n\rew'),
    'diff --git a/src/app.ts b/src/app.ts\nold mode 100644\nnew mode 100755\n',
  ])
    assert.equal(validLines({ diff: invalid }), false, invalid)
})

test('the verified new-side row must still match the entire preview line', () => {
  const matches = (text, truncated = false) =>
    matchesLine({ path, text, truncated, binary: false, size: Buffer.byteLength(text) }, line)
  assert.equal(matches('first\r\nnew\r\nmore\r\n'), true)
  assert.equal(matches('first\nnew'), true)
  assert.equal(matches('first\nnew\npart', true), true)
  assert.equal(matches('first\nnew', true), false)
  for (const text of ['new\nother', 'first\n new', 'first\nnew ', 'first\nnewer', 'first\rnew', 'first\n'])
    assert.equal(matches(text), false, text)
})

test('only current, unambiguous working files in the reviewed checkout can jump', () => {
  function can({
    p = project,
    worker = owner.id,
    state = {},
    row = file,
    preview = patch,
    from = '',
    to = '',
  } = {}) {
    return canJump(p, worker, { ...changes, files: [row], ...state }, row, preview, from, to)
  }
  const added = { ...file, status: 'untracked', deletions: 0 }
  const newFile = {
    diff: 'diff --git a/src/app.ts b/src/app.ts\nnew file mode 100644\n--- /dev/null\n+++ b/src/app.ts\n@@ -0,0 +1,2 @@\n+first\n+new\n',
  }
  assert.equal(can({ state: { revision: undefined }, row: added, preview: newFile }), true)
  assert.equal(can(), true)
  assert.equal(can({ state: { truncated: true } }), true)
  assert.equal(can({ state: { comparison }, from: base }), true)
  for (const options of [
    { p: { ...project, demo: true } },
    { p: { ...project, workers: [{ ...owner, archived: true }] } },
    { p: { ...project, workers: [{ ...owner, cwd: '/elsewhere' }] } },
    { p: { ...project, workers: [owner, { ...owner, archived: true }] } },
    { worker: 'absent' },
    { state: { cwd: project.cwd } },
    { state: { revision: undefined } },
    { row: { ...file, staged: false, unstaged: false } },
    { state: { comparison }, from: revision },
    { state: { branch: 'deadbeef' }, p: { ...project, workers: [{ ...owner, branch: 'deadbeef' }] } },
    { state: { files: [] } },
    { state: { files: [file, file] } },
    { state: { comparison: { ...comparison, target: revision } }, from: base },
    { state: { comparison }, from: base, to: revision },
    { row: { ...file, status: 'deleted' } },
    { row: { ...file, status: 'conflict' } },
    { row: { ...file, path: '.env' } },
    { preview: { diff: diff.replace('+++ b/src/app.ts', '+++ b/src/other.ts') } },
    { preview: { ...patch, binary: true } },
    { preview: { ...patch, truncated: true } },
    { preview: { diff: diff.replace('+1,4', '+1,9') } },
  ])
    assert.equal(can(options), false, JSON.stringify(options))
})

function request({
  worker = owner.id,
  original = changes,
  current = original,
  listing = {},
  fresh = patch,
  row,
  from = '',
} = {}) {
  const calls = []
  const act = async (type, args) => {
    calls.push({ type, ...args })
    if (type === 'listFiles')
      return { files: [entry], total: 1, truncated: false, branch: original.branch, checkoutId, ...listing }
    if (type === 'changes') return current
    if (type === 'diff') return fresh
    assert.fail('Unexpected action ' + type)
  }
  return { calls, panel: jumpPanel(project, worker, original, file, patch, act, row, from) }
}

test('handoff rechecks the path, changes and diff, leaving the actual read to Files', async () => {
  const shared = { ...changes, cwd: project.cwd, branch: project.branch }
  const branch = { ...changes, comparison: { kind: 'branch', name: 'main', revision: base } }
  for (const [worker, original, row, from] of [
    ['', shared, undefined, ''],
    [owner.id, { ...changes, comparison }, line, base],
    [owner.id, branch, line, 'refs/heads/main'],
    [owner.id, changes, { after: 4, text: 'last' }, ''],
  ]) {
    const { calls, panel } = request({ worker, original, row, from })
    const result = await panel
    assert.deepEqual(calls.map(({ type }) => type).sort(), ['changes', 'diff', 'listFiles'])
    for (const action of calls) {
      assert.equal(action.worker, worker)
      if (action.type === 'listFiles') assert.equal(action.query, path)
      if (action.type === 'changes') assert.equal(action.base, from)
      if (action.type === 'diff') {
        assert.equal(action.base, original.comparison?.revision ?? from)
        assert.equal(action.path, path)
      }
    }
    assert.equal(result.kind, 'files')
    assert.equal(result.worker, worker || undefined)
    assert.equal(result.file, path)
    assert.equal(result.diffLocation.checkoutId, checkoutId)
    assert.equal(result.diffLocation.branch, original.branch)
    assert.ok(result.diffLocation.target)
    assert.deepEqual(result.diffLocation.location, row && { path, start: row.after, end: row.after })
    if (row) {
      const text = 'first\nnew\nmore\nlast\n'
      const source = { path, text, binary: false, truncated: false, size: text.length }
      assert.equal(result.diffLocation.matches(source), true)
      assert.equal(result.diffLocation.matches({ ...source, text: text.replace('first', 'other') }), false)
      assert.equal(result.diffLocation.matches({ ...source, text: text.replace(row.text, 'changed') }), false)
    }
  }
})

test('a stale diff, HEAD, base, file or unverified checkout cannot open a panel', async () => {
  const original = { ...changes, comparison }
  for (const options of [
    { row: { after: 2, text: 'new ' } },
    { row: { after: 2, text: 'old' } },
    { row: { after: 3, text: 'new' } },
    { current: { ...changes, revision: base } },
    { current: { ...changes, cwd: '/elsewhere' } },
    { current: { ...changes, files: [{ ...file, staged: true }] } },
    { current: { ...changes, files: [] } },
    { current: { ...changes, files: [file, file] } },
    { original, from: base, current: { ...original, comparison: { ...comparison, revision } } },
    { fresh: { ...patch, diff: diff.replace('+more', '+changed') } },
    { fresh: { ...patch, truncated: true } },
    { listing: { files: [{ ...entry, path: 'src/App.ts' }] } },
    { listing: { files: [], total: 0 } },
    { listing: { files: [entry, entry], total: 2 } },
    { listing: { truncated: true } },
    { listing: { checkoutId: 'bad' } },
    { listing: { branch: 'another' } },
  ]) {
    const { panel, calls } = request({ row: line, ...options })
    await assert.rejects(panel, Error, JSON.stringify(options))
    assert.ok(calls.every(({ type }) => ['changes', 'diff', 'listFiles'].includes(type)))
  }
})

test('unborn Git checkout uses a literal current path, rejects changed bytes and unrelated worktrees', async (t) => {
  const cwd = temporaryRepository(t)
  const foreign = temporaryRepository(t)
  const filename = '[id] sample.ts'
  const text = 'first\r\nsecond\r\n'
  const p = { id: 'sample', cwd, branch: 'main', workers: [] }
  const selected = { after: 2, text: 'second' }
  for (const repo of [cwd, foreign]) writeFileSync(join(repo, filename), text)
  async function inspect(repo, worker) {
    const original = await readChanges(repo)
    const patch = await readDiff(repo, filename)
    const act = (type, data) =>
      type === 'changes'
        ? readChanges(repo)
        : type === 'diff'
          ? readDiff(repo, data.path)
          : filesAction(p, { type, ...data })
    return () =>
      jumpPanel(
        p,
        worker,
        original,
        original.files.find((item) => item.path === filename),
        patch,
        act,
        selected,
      )
  }
  writeFileSync(join(cwd, 'oversize.log'), 'x'.repeat(256 * 1024 + 1))
  assert.equal((await readChanges(cwd)).truncated, true)
  const open = await inspect(cwd, '')
  const { diffLocation: destination } = await open()
  const source = await filesAction(p, {
    type: 'readFile',
    worker: '',
    path: filename,
    checkoutId: destination.checkoutId,
  })
  assert.equal(destination.matches(source), true)
  writeFileSync(join(cwd, filename), text.replace('first', 'other'))
  await assert.rejects(open, /checkout or diff changed/)
  p.workers = [{ id: 'outside', cwd: foreign, branch: 'main' }]
  const external = await inspect(foreign, 'outside')
  await assert.rejects(external, /checkout/i)
})
