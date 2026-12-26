// Frozen server/files modules at 0d9dd94. Demo data exercises the actual
// search and pagination code without relying on access to the host checkout.
import { readFileSync } from 'node:fs'

const files = {}
for (const name of ['demo', 'excerpt', 'pages', 'preview', 'search']) {
  const file = name + '.mjs'
  files[file] = readFileSync(new URL('./files/' + file + '.txt', import.meta.url), 'utf8')
}

const setup = `import assert from 'node:assert/strict'
import test from 'node:test'
import { examples } from './demo.mjs'
import { excerpt } from './excerpt.mjs'
import { literalPattern, searchFiles } from './search.mjs'

function search(text, query, compact, cursor) {
  examples.set('sample.txt', text)
  const entries = new Map([['sample.txt', {}]])
  return searchFiles(null, { entries, omitted: 0 }, literalPattern(query), 'demo', cursor, compact)
}
`

export const trial = {
  name: 'files',
  title:
    'Add an optional compact boolean as the fifth argument of excerpt and sixth of searchFiles. When true, use the same centered clipping algorithm with a 160 UTF-16 unit limit instead of 240, including ellipses. Keep highlights intact, avoid splitting surrogate pairs and preserve source positions, paging and default behavior. Support demo results even when truncated is undefined.',
  files,
  edit: ['excerpt.mjs', 'search.mjs'],
  test:
    setup +
    `
test('compact excerpts center the literal match within 160 units', () => {
  const row = 'a'.repeat(100) + 'find' + 'b'.repeat(100)
  const hit = excerpt(row, 100, 4, false, true)
  assert.equal(hit.snippet, '…' + 'a'.repeat(77) + 'find' + 'b'.repeat(77) + '…')
  assert.equal(hit.snippet.slice(hit.from, hit.to), 'find')
  assert.equal(excerpt(row, 100, 4, false).snippet, row)
})

test('compact search keeps original source positions and highlight case', async () => {
  const row = 'a'.repeat(110) + 'Find' + 'b'.repeat(110)
  const { matches: [hit] } = await search('intro\\n' + row, 'find', true)
  assert.equal(hit.snippet.length, 160)
  assert.equal(hit.line, 2)
  assert.equal(hit.column, 111)
  assert.equal(hit.snippet.slice(hit.from, hit.to), 'Find')
  assert.equal((await search(row, 'find')).matches[0].snippet, row)
})
`,
  check:
    setup +
    `
test('clip without splitting either edge of a surrogate pair', () => {
  const row = 'a'.repeat(40) + '🚀' + 'a'.repeat(76) + 'FIND' + 'b'.repeat(76) + '🚀' + 'b'.repeat(40)
  const hit = excerpt(row, 118, 4, false, true)
  assert.equal(hit.snippet, '…' + 'a'.repeat(76) + 'FIND' + 'b'.repeat(76) + '…')
  assert.equal(hit.snippet.slice(hit.from, hit.to), 'FIND')
})

test('count truncation markers and preserve the ordinary width', () => {
  const row = 'x'.repeat(160)
  assert.equal(excerpt(row, 0, 1, false, true).snippet, row)
  assert.equal(excerpt(row, 0, 1, true, true).snippet, row.slice(0, 158) + '…')
  assert.equal(excerpt(row, 0, 1, true, false).snippet, row + '…')
  assert.equal(excerpt('x'.repeat(280), 130, 2, false).snippet.length, 240)
})

test('resume on the next matching line and retain a full 128-unit literal', async () => {
  const query = '[.]'.repeat(42) + '💡'
  const row = 'x'.repeat(144) + query
  const text = Array(101).fill(row).join('\\r\\n')
  const first = await search(text, query, true)
  assert.equal(first.matches.length, 100)
  assert.ok(first.nextCursor)
  const last = await search(text, query, true, first.nextCursor)
  assert.equal(last.matches.length, 1)
  assert.equal(last.matches[0].line, 101)
  for (const hit of [first.matches[0], last.matches[0]]) {
    assert.equal(hit.column, 145)
    assert.equal(hit.snippet, '…' + row.slice(-158))
    assert.equal(hit.snippet.slice(hit.from, hit.to), query)
  }
})
`,
}
