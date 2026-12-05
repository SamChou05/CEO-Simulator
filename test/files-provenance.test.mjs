import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Exercise the editor's browser module in memory, including its actual formatter.
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/files/provenance.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { checkFileEvidence } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

function range(path, start, text) {
  const end = start + text.split('\n').length - 1
  return { path, start, end, digest: createHash('sha256').update(text).digest('hex') }
}

function fixture(t) {
  const cwd = temporaryRepository(t)
  const p = { id: 'project', cwd, workers: [{ id: 'agent' }, { id: 'peer' }] }
  const reads = []
  const act = (type, data) => {
    reads.push({ type, ...data })
    return filesAction(p, { type, ...data })
  }
  const write = (path, text) => writeFileSync(join(cwd, path), text)
  const evidence = (...ranges) => ({ project: p.id, worker: '', cwd, ranges })
  const check = (info, context) => checkFileEvidence(act, p, 'agent', info, context)
  return { cwd, p, act, reads, write, evidence, check }
}

test('refresh proposes unique whole-line moves and suffix changes without losing edits', async (t) => {
  const { write, reads, evidence, check } = fixture(t)
  const long = 'z'.repeat(600)
  const before = evidence(
    range('one.ts', 2, '🌱\n~~~'),
    range('two.ts', 1, long + 'a'),
    range('one.ts', 4, 'end'),
  )
  const context = [
    'My instructions',
    'Source excerpt from one.ts#L2-L3\n~~~~\n🌱\n~~~\n~~~~',
    'Source excerpt from two.ts#L1\n~~~\n' + long + 'a\n~~~',
    'Source excerpt from one.ts#L4\n~~~\nend\n~~~',
    'Keep this note.',
  ].join('\n\n')
  const original = structuredClone(before)
  write('one.ts', 'outside\r\n🌱\r\n~~~\r\nend\r\n')
  write('two.ts', long + 'a\nother edits')
  assert.equal((await check(before, context)).status, 'current')
  assert.deepEqual(reads.splice(0), [
    { type: 'readFile', worker: '', path: 'one.ts' },
    { type: 'readFile', worker: '', path: 'two.ts' },
  ])
  write('one.ts', 'added\noutside\n🌱\n~~~\nend\n')
  write('two.ts', long + 'b\nother edits')
  const result = await check(before, context)
  assert.equal(result.status, 'changed')
  assert.equal(reads.length, 2)
  assert.equal(
    result.refresh.context,
    context
      .replace('L2-L3', 'L3-L4')
      .replace(long + 'a', long + 'b')
      .replace('one.ts#L4', 'one.ts#L5'),
  )
  assert.deepEqual(
    result.refresh.fileEvidence,
    evidence(range('one.ts', 3, '🌱\n~~~'), range('two.ts', 1, long + 'b'), range('one.ts', 5, 'end')),
  )
  assert.deepEqual(before, original, 'Checking cannot update captured evidence silently')
  assert.deepEqual(
    await check(before, context),
    result,
    'Keeping the original does not approve it permanently',
  )
  assert.equal((await check(result.refresh.fileEvidence, result.refresh.context)).status, 'current')
})

test('ambiguous or removed blocks, edited citations and oversized replacements require a choice', async (t) => {
  const { write, evidence, check } = fixture(t)
  const before = evidence(range('a', 2, 'saved'))
  const context = 'Source excerpt from a#L2\n~~~\nsaved\n~~~'
  for (const [file, edited] of [
    ['saved\nother\nsaved', context],
    ['missing', context],
    ['first\nnew', undefined],
    ['first\nnew', context.replace('saved', 'user edit')],
    ['first\nnew', context + '\n' + context],
    ['first\n' + 'x'.repeat(12001), context],
  ]) {
    write('a', file)
    const result = await check(before, edited)
    assert.equal(result.status, 'changed')
    assert.equal(result.refresh, undefined)
  }
  write('a', 'saved\nother\nnot saved')
  const moved = await check(before, context)
  assert.equal(moved.refresh.context, context.replace('L2', 'L1'))
  // One range moved and another was edited in the same file. The old line
  // numbers are no longer reliable anchors for replacing the edited block.
  write('a', 'added\nfirst\nsaved\nunrelated\nmodified')
  const mixed = await check(
    evidence(before.ranges[0], range('a', 4, 'old')),
    context + '\n\nSource excerpt from a#L4\n~~~\nold\n~~~',
  )
  assert.equal(mixed.status, 'changed')
  assert.equal(mixed.refresh, undefined)
})

test('unavailable sources never return partial proposals, raw secrets or clipped matches', async (t) => {
  const { write, evidence, check } = fixture(t)
  const before = evidence(range('a', 1, 'old'), range('b', 2, 'saved'))
  const context = 'Source excerpt from a#L1\n~~~\nold\n~~~\n\nSource excerpt from b#L2\n~~~\nsaved\n~~~'
  write('a', 'proposed change')
  for (const data of [undefined, 'head\nsaved\u0000', 'head\nsaved\n' + 'ghp_' + 'x'.repeat(35)]) {
    if (data !== undefined) write('b', data)
    const result = await check(before, context)
    assert.equal(result.status, 'unavailable')
    assert.equal(result.refresh, undefined)
    assert.doesNotMatch(JSON.stringify(result), /ghp_|proposed change/)
  }
  // Only the first five letters of the second line fit in the preview.
  write('b', 'x'.repeat(256 * 1024 - 6) + '\nsaved suffix')
  const clipped = await check(before, context)
  assert.equal(clipped.status, 'unavailable')
  assert.equal(clipped.refresh, undefined)
  // A complete line can be checked in a partial preview, but a move cannot
  // be established uniquely without access to the rest of that file.
  const onlyB = evidence(range('b', 2, 'saved'))
  const tail = 'x'.repeat(256 * 1024)
  write('b', 'head\nsaved\n' + tail)
  assert.equal((await check(onlyB)).status, 'current')
  write('b', 'head\nadded\nsaved\n' + tail + '\nsaved')
  const partial = await check(onlyB, context)
  assert.equal(partial.status, 'changed')
  assert.equal(partial.refresh, undefined)
  write('.gitignore', 'b\n')
  assert.equal((await check(before, context)).status, 'unavailable')
})

test('stale projects, agents and worktrees cannot silently fall back to shared source', async (t) => {
  const { act, reads, p, write, evidence, check } = fixture(t)
  const item = range('a', 1, 'same')
  const info = evidence(item)
  write('a', 'same')
  p.workers.push({ id: 'archived', archived: true }, { id: 'isolated', cwd: join(p.cwd, 'other') })
  for (const id of ['unknown', 'archived', 'isolated'])
    assert.equal((await checkFileEvidence(act, p, id, info)).status, 'checkout')
  for (const patch of [
    { project: 'other' },
    { worker: 'unknown' },
    { worker: 'isolated' },
    { cwd: '/missing' },
  ])
    assert.equal((await check({ ...info, ...patch })).status, 'checkout')
  for (const ranges of [[], Array(7).fill(item), [range('../a', 1, 'same')], [{ ...item, start: 0 }]])
    assert.equal((await check({ ...info, ranges })).status, 'unavailable')
  assert.equal(reads.length, 0)
  assert.equal((await checkFileEvidence(act, p, 'peer', info)).status, 'current')
  const pending = check(info)
  p.workers[0].archived = true
  assert.equal((await pending).status, 'checkout')
})

test('the source selector is independent of the assignee and cannot follow a moved checkout', async () => {
  const p = {
    id: 'p',
    cwd: '/project',
    workers: [
      { id: 'source', cwd: '/linked' },
      { id: 'peer', cwd: '/linked' },
    ],
  }
  const info = { project: p.id, cwd: '/linked', worker: 'source', ranges: [range('a', 1, 'linked')] }
  const calls = []
  const read = async (type, payload) => {
    calls.push({ type, ...payload })
    return { path: 'a', text: 'linked', size: 6, binary: false, truncated: false }
  }
  assert.equal((await checkFileEvidence(read, p, 'peer', info)).status, 'current')
  for (const id of ['source', 'peer']) {
    p.workers.push({ id, cwd: '/other' })
    assert.equal((await checkFileEvidence(read, p, 'peer', info)).status, 'checkout')
    p.workers.pop()
  }
  p.workers[0].cwd = '/other'
  assert.equal((await checkFileEvidence(read, p, 'peer', info)).status, 'checkout')
  p.workers.shift()
  assert.equal((await checkFileEvidence(read, p, 'peer', info)).status, 'checkout')
  assert.deepEqual(calls, [{ type: 'readFile', worker: 'source', path: 'a' }])
})

test('an unavailable file can be kept only after confirming the checkout is still reachable', async (t) => {
  const { p, act, reads, evidence } = fixture(t)
  const { checkoutId } = await filesAction(p, { type: 'listFiles' })
  const item = { ...evidence(range('missing', 1, 'captured')), checkoutId }
  const missing = await checkFileEvidence(act, p, 'agent', item)
  assert.equal(missing.status, 'unavailable')
  assert.ok(missing.reviewId)
  assert.deepEqual(reads, [
    { type: 'readFile', worker: '', checkoutId, path: 'missing' },
    { type: 'listFiles', worker: '', checkoutId, query: 'missing' },
  ])
  const offline = await checkFileEvidence(
    async () => {
      throw new Error('offline')
    },
    p,
    'agent',
    item,
  )
  assert.equal(offline.status, 'unavailable')
  assert.equal(offline.reviewId, undefined)
})
