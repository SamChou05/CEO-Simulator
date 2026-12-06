import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import test from 'node:test'

const source = await readFile(new URL('../src/worktreeLines.ts', import.meta.url), 'utf8')
const { compareLines, withContext } = await import(
  'data:text/javascript,' + encodeURIComponent(stripTypeScriptTypes(source))
)

test('worktree lines keep terminators, blanks and both original line sequences', () => {
  for (const [left, right, added, removed] of [
    ['', '', 0, 0],
    ['', '\n', 1, 0],
    ['x\ny\n', 'x\ny', 1, 1],
    ['a\r\nb\rc', 'a\nb\nc', 2, 2],
    ['a\na\nb\n', 'a\nb\na\nb\n', 1, 0],
    ['a\n\nb\n\nc\n', '\na\n\nc\n', 1, 2],
    ['a\n' + '\n'.repeat(10000) + 'old', 'A\n' + '\n'.repeat(10000) + 'new', 2, 2],
  ]) {
    const result = compareLines(left, right)
    assert.equal(result.additions, added)
    assert.equal(result.deletions, removed)
    for (const [side, text] of [
      ['left', left],
      ['right', right],
    ]) {
      assert.equal(result.rows.map((row) => result[side][row[side]]).join(''), text)
    }
    for (const row of result.rows)
      assert.equal(row.changed, result.left[row.left] !== result.right[row.right])
  }
})

test('folding keeps context on both sides of each difference', () => {
  const original = Array.from({ length: 40 }, (_, i) => String(i))
  const changed = original.map((s, i) => (i === 10 || i === 25 ? 'new' : s))
  const { rows } = compareLines(original.join('\n'), changed.join('\n'))
  assert.deepEqual(withContext(rows), [7, ...rows.slice(7, 14), 8, ...rows.slice(22, 29), 11])
})
