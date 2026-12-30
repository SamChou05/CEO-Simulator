import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/routines/revisionDiff.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { revisionDiff } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

const same = (text) => ({ kind: 'same', text })
const remove = (text) => ({ kind: 'remove', text })
const add = (text) => ({ kind: 'add', text })

function check(before, after) {
  const chunks = revisionDiff(before, after)
  assert.equal(
    chunks
      .filter((piece) => piece.kind !== 'add')
      .map((piece) => piece.text)
      .join(''),
    before,
  )
  assert.equal(
    chunks
      .filter((piece) => piece.kind !== 'remove')
      .map((piece) => piece.text)
      .join(''),
    after,
  )
  for (const [index, piece] of chunks.entries()) {
    assert.ok(['same', 'add', 'remove'].includes(piece.kind))
    assert.ok(piece.text.length)
    assert.notEqual(piece.kind, chunks[index - 1]?.kind)
  }
  return chunks
}

test('represents no change and single-sided edits without empty chunks', () => {
  assert.deepEqual(check('', ''), [])
  assert.deepEqual(check('  Same complete draft.\r\n', '  Same complete draft.\r\n'), [
    same('  Same complete draft.\r\n'),
  ])
  assert.deepEqual(check('', 'New draft\n'), [add('New draft\n')])
  assert.deepEqual(check('Old draft\t', ''), [remove('Old draft\t')])
})

test('isolates a changed word and a later insertion in the same paragraph', () => {
  const before = 'Send the short report tomorrow. Keep a copy.'
  const after = 'Send the final report tomorrow. Keep a signed copy.'
  assert.deepEqual(check(before, after), [
    same('Send the '),
    remove('short'),
    add('final'),
    same(' report tomorrow. Keep a '),
    add('signed '),
    same('copy.'),
  ])
})

test('aligns repeated words deterministically and keeps the other occurrences', () => {
  const before = 'check check once and check again'
  const after = 'check once and check twice again'
  const chunks = check(before, after)
  assert.deepEqual(chunks, check(before, after))
  assert.deepEqual(
    chunks.filter(({ kind }) => kind !== 'same'),
    [remove('check '), add('twice ')],
  )
})

test('preserves UTF-16 text without normalization and keeps joined emoji together', () => {
  const before = 'cafe\u0301 and 👩🏾‍💻 今天\r\n'
  const after = 'café and 🧑🏻‍💻 今天\r\n'
  assert.deepEqual(check(before, after), [
    remove('cafe\u0301'),
    add('café'),
    same(' and '),
    remove('👩🏾‍💻'),
    add('🧑🏻‍💻'),
    same(' 今天\r\n'),
  ])
  check('これは日本語です。', 'こちらは日本語です。')
  check('قبل التعديل\u200f', 'بعد التعديل\u200f')
  check('before\ud800 after\u0000', 'before\udc00 after\t')
})

test('reconstructs whitespace-only changes as well as edits between unchanged words', () => {
  assert.deepEqual(check('one\r\ntwo', 'one\ntwo'), [same('one'), remove('\r\n'), add('\n'), same('two')])
  check(' \t \r\n ', '\u00a0\n\t')
  const chunks = check('one \t two\r\nthree\n', 'one two\nthree\t')
  assert.equal(
    chunks
      .filter(({ kind }) => kind === 'same')
      .map(({ text }) => text)
      .join('')
      .replace(/\s/g, ''),
    'onetwothree',
  )
})

test('retains a long unchanged section between small separated edits', () => {
  const middle = 'repeated words in a long document. '.repeat(660)
  const before = 'Start early. ' + middle + 'End late.'
  const after = 'Start later. ' + middle + 'End promptly.'
  assert.deepEqual(check(before, after), [
    same('Start '),
    remove('early'),
    add('later'),
    same('. ' + middle + 'End '),
    remove('late'),
    add('promptly'),
    same('.'),
  ])
})

test('bounds large unrelated revisions and preserves common edges', () => {
  const header = 'Shared heading\r\n'
  const footer = '\r\nShared footer'
  const before = '!'.repeat(24_000)
  for (const after of ['?'.repeat(24_000), '?'.repeat(32_000)]) {
    assert.deepEqual(check(header + before + footer, header + after + footer), [
      same(header),
      remove(before),
      add(after),
      same(footer),
    ])
  }
  const oversized = 'a'.repeat(100_000)
  assert.deepEqual(check(oversized, oversized + 'b'), [remove(oversized), add(oversized + 'b')])
})

test('reconstructs varied short inputs across many ambiguous alignments', () => {
  const tokens = ['see', 'see', 'new', '世', '❤️', '\t', ' ', '\r\n', '-', 'é']
  let state = 17411
  const integer = (limit) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return (state >>> 8) % limit
  }
  const text = () => Array.from({ length: integer(35) }, () => tokens[integer(tokens.length)]).join('')
  for (let attempt = 0; attempt < 300; attempt++) check(text(), text())
})

test('one word in a maximum-size pane edit does not highlight the whole document', () => {
  const head = 'Launch schedule for the café ☕️. '.repeat(1100)
  const tail = '\n' + 'X'.repeat(48000 - head.length - 'Friday\n'.length)
  const before = head + 'Friday' + tail
  const after = head + 'Monday' + tail
  assert.equal(before.length, 48000)
  assert.deepEqual(check(before, after), [same(head), remove('Friday'), add('Monday'), same(tail)])
})
