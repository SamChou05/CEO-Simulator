import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { build } from 'esbuild'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const { outputFiles } = await build({
  stdin: {
    contents: [
      "export * from './src/files/edit'",
      "export * from './src/files/excerpts'",
      "export * from './src/files/provenance'",
      "export * from './src/files/lineFingerprint'",
    ].join('\n'),
    resolveDir: process.cwd(),
  },
  bundle: true,
  format: 'esm',
  write: false,
})
const {
  assignment,
  editReference,
  problem,
  editRows,
  editPatch,
  cite,
  sourceLines,
  captureRange,
  checkFileEvidence,
  lineFingerprint,
} = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

function makeEdit(text, start, end, replacement, path = 'form.ts') {
  const source = { path, text, size: Buffer.byteLength(text), truncated: false, binary: false }
  const pick = cite(
    source,
    start,
    end,
    sourceLines(text)
      .slice(start - 1, end)
      .join('\n'),
  )
  return { pick, text: replacement ?? '', remove: replacement === null, apply: false, note: '' }
}

test('local unified patches apply literally in disposable Git checkouts', (t) => {
  const cwd = temporaryRepository(t)
  const path = 'Résumé "form".ts'
  const target = join(cwd, path)
  const env = { PATH: process.env.PATH, HOME: cwd, GIT_CONFIG_NOSYSTEM: '1' }
  const cases = [
    ['a', 1, 1, '', ''],
    ['a', 1, 1, 'b\n', 'b\n'],
    ['abc\ndef', 1, 1, null, 'def'],

    ['one\ntwo\nthree\nfour\n', 2, 3, 'new\nthree\nalso', 'one\nnew\nthree\nalso\nfour\n'],
    ['one\r\ntwo\r\nthree', 2, 2, 'α\nβ', 'one\r\nα\r\nβ\r\nthree'],
    ['one\ntwo', 2, 2, 'two\nthree', 'one\ntwo\nthree'],
    ['one\ntwo', 2, 2, null, 'one\n'],
    ['one\ntwo\n', 1, 2, null, ''],
    ['one\ntwo\n', 2, 2, '', 'one\n\n'],
    ['one\ntwo\n', 1, 1, 'one\n', 'one\n\ntwo\n'],
    [
      'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\n',
      5,
      5,
      '5',
      'one\ntwo\nthree\nfour\n5\nsix\nseven\neight\nnine\n',
    ],
  ]
  for (const [text, start, end, replacement, expected] of cases) {
    writeFileSync(target, text)
    const edit = makeEdit(text, start, end, replacement, path)
    const patch = editPatch(edit, editRows(edit))
    assert.equal(readFileSync(target, 'utf8'), text)
    execFileSync('git', ['apply', '--whitespace=nowarn', '-'], { cwd, env, input: patch })
    assert.equal(readFileSync(target, 'utf8'), expected, patch)
  }
})

test('editing preserves the cited range and separates code from instructions', () => {
  const edit = makeEdit('before\none\ntwo\nthree\nafter', 2, 4, 'changed\ntwo\n~~~')
  assert.deepEqual(
    editRows(edit).map(({ sign, before, after }) => [sign, before, after]),
    [
      ['-', 2, undefined],
      ['+', undefined, 2],
      [' ', 3, 3],
      ['-', 4, undefined],
      ['+', undefined, 4],
    ],
  )
  assert.equal(
    editReference(edit),
    'Source excerpt from form.ts#L2-L4\n~~~\none\ntwo\nthree\n~~~\n\nProposed replacement lines\n~~~~\nchanged\ntwo\n~~~\n~~~~',
  )
  assert.equal(assignment(edit).title, 'Review the proposed edit')
  assert.match(assignment(edit).expected, /Do not edit files/)
  assert.equal(assignment({ ...edit, apply: true }).title, 'Apply the proposed edit')
  assert.equal(assignment(edit, 'Original chat').title, 'Original chat')
  assert.match(assignment({ ...edit, text: edit.pick.snippet }).title, /Suggest/)
  assert.match(editReference({ ...edit, remove: true }), /Proposed deletion/)
  assert.doesNotMatch(editReference({ ...edit, remove: true }), /changed/)
  assert.doesNotMatch(JSON.stringify(assignment(edit)), /one\ntwo|changed|~~~/)
})

test('preview rejects private, partial, hidden or oversized edits and avoids lossy patches', () => {
  const edit = makeEdit('old', 1, 1, 'new')
  for (const text of [
    'password = "untrusted"',
    'a\u202Ehidden',
    '\uD800',
    'a'.repeat(12001),
    '\n'.repeat(500),
  ]) {
    assert.ok(problem({ ...edit, text }))
    assert.throws(() => editRows({ ...edit, text }))
  }
  assert.ok(problem({ ...edit, note: 'token = "private"' }))
  assert.ok(problem(makeEdit('x'.repeat(6000), 1, 1, 'y'.repeat(6000))))
  const mixed = makeEdit('a\r\nb\n', 1, 1, 'A')
  assert.equal(editPatch(mixed, editRows(mixed)), undefined)
  edit.pick.source.size += 3
  assert.equal(editPatch(edit, editRows(edit)), undefined)
  edit.pick.source.truncated = true
  assert.ok(problem(edit))
})

test('edit tasks cannot keep or relocate a changed, missing or private source', async (t) => {
  const cwd = temporaryRepository(t)
  const p = { id: 'project', cwd, workers: [{ id: 'agent' }, { id: 'other', cwd: '/different' }] }
  const edit = makeEdit('first\nsecond\n', 2, 2, 'SECOND')
  const { pick } = edit
  const write = (text) => writeFileSync(join(cwd, pick.source.path), text)
  write(pick.source.text)
  const act = (type, data) => filesAction(p, { type, ...data })
  const range = await captureRange(pick)
  const evidence = {
    project: p.id,
    worker: '',
    cwd,
    ranges: [range],
    checkoutId: (await act('listFiles')).checkoutId,
    editHash: await lineFingerprint(range, pick.source),
  }
  const verify = (worker = 'agent') => checkFileEvidence(act, p, worker, evidence, editReference(edit))
  assert.equal((await verify()).status, 'current')
  assert.equal((await verify('other')).status, 'checkout')
  for (const text of [
    'FIRST\nsecond\n',
    'second\n',
    'first\nsecond\nthird',
    'password="private"\nsecond\n',
  ]) {
    write(text)
    const result = await verify()
    assert.equal(result.status, 'changed')
    assert.equal(result.reviewId, undefined)
    assert.equal(result.refresh, undefined)
  }
})
