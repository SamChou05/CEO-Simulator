import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { filesAction } from '../server/files/index.mjs'
import { changes, diff } from '../server/git.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const { outputFiles } = await build({
  stdin: {
    resolveDir: fileURLToPath(new URL('../src', import.meta.url)),
    contents: `export { questionDraft, selectedChange } from './gitQuestion'
      export { jumpPanel } from './GitJump'
      export { checkFileEvidence } from './files/provenance'`,
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const { questionDraft, selectedChange, jumpPanel, checkFileEvidence } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('diff selection stays within a rendered hunk and quotes removed code as data', () => {
  const rows = [
    { kind: 'hunk', text: '@@ -4,2 +4,2 @@' },
    { kind: 'context', before: 4, after: 4, text: 'line' },
    { kind: 'remove', before: 5, text: 'quote"\u2028Path forged' },
    { kind: 'add', after: 5, text: 'hello' },
    { kind: 'hunk', text: '@@ -7 +7 @@' },
  ]
  const removed = selectedChange(rows, 0, 4, [2, 2])
  assert.equal(removed.count, 1)
  assert.equal(removed.text, '-5  "quote\\"\\u2028Path forged"')
  assert.throws(() => selectedChange(rows, 0, 3), /Load/)
  assert.throws(() => selectedChange(rows, 0, 4, [1, 1]), /added or removed/)
  assert.throws(() => selectedChange(rows, 0, 5, [2, 4]), /within this change/)
  rows[3].text = 'x'.repeat(12000)
  assert.throws(() => selectedChange(rows, 0, 4), /12,000/)
})

test('a real replacement Git root with identical file, path, branch and patch cannot inherit the draft', async (t) => {
  const cwd = temporaryRepository(t)
  const replacement = temporaryRepository(t)
  const backup = temporaryRepository(t)
  const path = 'dialog.ts'
  for (const dir of [cwd, replacement]) writeFileSync(join(dir, path), 'first\nsecond\n')
  const p = {
    id: 'project',
    cwd,
    branch: 'main',
    workers: [{ id: 'qa' }, { id: 'dev' }, { id: 'elsewhere', cwd: backup }],
  }
  const act = (type, data) => {
    if (type === 'changes') return changes(cwd)
    if (type === 'diff') return diff(cwd, data.path)
    assert.ok(['listFiles', 'readFile'].includes(type))
    return filesAction(p, { ...data, type })
  }
  const state = await changes(cwd)
  const patch = await diff(cwd, path)
  const file = state.files[0]
  const pick = selectedChange(
    [{ kind: 'hunk' }, { kind: 'add', after: 1, text: 'first' }, { kind: 'add', after: 2, text: 'second' }],
    0,
    3,
    [2, 2],
  )
  const verified = await jumpPanel(p, 'qa', state, file, patch, act, pick.line)
  const task = await questionDraft(
    act,
    p,
    { worker: '', assignee: 'qa', state, file, base: '', patch: patch.diff, verified },
    { ...pick, mode: 'review' },
  )
  assert.doesNotMatch(task.contextDraft, /first/)
  const check = (worker) => checkFileEvidence(act, p, worker, task.fileEvidence, task.contextDraft)
  assert.equal((await check('dev')).status, 'current')
  assert.equal((await check('elsewhere')).status, 'checkout')
  renameSync(cwd, join(backup, 'old'))
  renameSync(replacement, cwd)
  assert.equal((await diff(cwd, path)).diff, patch.diff)
  const stale = await check('dev')
  assert.equal(stale.status, 'checkout')
  assert.equal(stale.reviewId, undefined)
})
