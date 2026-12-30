// Reuse the five unmodified Relay search files from the earlier trial.
import { trial as original } from '../multifile/files.mjs'

const setup = String.raw`import assert from 'node:assert/strict'
import test from 'node:test'
import * as demo from './demo.mjs'
import { excerpt } from './excerpt.mjs'
import * as pagination from './pages.mjs'
import { literalPattern, searchFiles } from './search.mjs'

const path = 'example.txt'
function run(text, options, cursor, query = 'find') {
  demo.examples.set(path, text)
  return searchFiles(null, {entries: new Map([[path, false]]), omitted: 0}, literalPattern(query), 'demo', cursor, options)
}
`

const search = {
  name: 'Search',
  edit: ['search.mjs', 'pages.mjs'],
  title:
    'Add optional sixth argument options to searchFiles. Export searchOptions(options) from pages.mjs and use it to normalize {limit, compact}, defaults 100 and false. Reject non-objects, null, arrays, unknown keys, limits other than integers from 1 to 100 and nonboolean compact with Error (undefined means absent). Apply the limit throughout pagination including reasons, preserve ordering, resume and stale checks, and bind cursors to both normalized settings. Pass compact as the fifth argument to excerpt. Its implementation is separate.',
  test:
    setup +
    String.raw`
test('normalize options and reject bad requests', async () => {
  assert.equal(typeof pagination.searchOptions, 'function')
  assert.deepEqual(pagination.searchOptions(), {limit: 100, compact: false})
  assert.deepEqual(pagination.searchOptions({limit: 2}), {limit: 2, compact: false})
  for (const bad of [{limit: 0}, {limit: 101}, {compact: 'no'}, {extra: 1}])
    await assert.rejects(run('find', bad))
})

test('page within one file and reject changed settings', async () => {
  const text = 'find\r\nfind\r\nfind'
  const page = await run(text, {limit: 2})
  assert.deepEqual(page.matches.map(m => m.line), [1, 2])
  assert.deepEqual(page.reasons, ['2 matching lines reached.'])
  const next = await run(text, {compact: false, limit: 2}, page.nextCursor)
  assert.deepEqual(next.matches.map(m => m.line), [3])
  assert.equal(next.nextCursor, undefined)
  await assert.rejects(run(text, {limit: 3}, page.nextCursor), {message: pagination.stale})
  await assert.rejects(run(text, {limit: 2, compact: true}, page.nextCursor), {message: pagination.stale})
})
`,
}

const display = {
  name: 'Display',
  edit: ['excerpt.mjs', 'demo.mjs'],
  title:
    'Add optional fifth boolean compact to excerpt. Use the existing centered clipping algorithm at 160 UTF-16 units when true, otherwise 240. Count ellipses, treat missing truncated as false and preserve surrogate boundaries and highlights. In demo.mjs export demoExcerpt(path, line, column, length, compact = false) returning the same excerpt object for a hit in examples. Split CRLF, CR and LF. Line and UTF-16 column are 1-based. Return undefined for missing files, non-positive or non-integer coordinates or length, out-of-row ranges or ranges that split a surrogate pair.',
  test:
    setup +
    String.raw`
test('render the compact hit and retain default width', () => {
  const row = 'a'.repeat(110) + 'Find' + 'b'.repeat(110)
  const hit = excerpt(row,110,4,undefined,true)
  assert.deepEqual(hit, {snippet: '…' + 'a'.repeat(77) + 'Find' + 'b'.repeat(77) + '…', from:78, to:82})
  assert.equal(excerpt(row,110,4,false).snippet,row)
})

test('viewer rebuilds a hit from a demo location', () => {
  assert.equal(typeof demo.demoExcerpt, 'function')
  demo.examples.set(path, 'first\r\nnext\r💡hit')
  assert.deepEqual(demo.demoExcerpt(path,3,3,3), {snippet:'💡hit',from:2,to:5})
  for (const args of [[0,1,1], [3,1,1], [3,2,1], [3,3,4], [3,3,0]])
    assert.equal(demo.demoExcerpt(path,...args), undefined)
})
`,
}

export const trial = {
  name: 'search',
  files: original.files,
  parts: [search, display],
  check:
    setup +
    String.raw`
test('limits are strict and defaults are interchangeable', async () => {
  assert.equal(typeof pagination.searchOptions, 'function')
  for (const bad of [false, null, [], 3, {limit:1.5}, {limit:'2'}, {compact:0}, {limit:null}])
    assert.throws(()=>pagination.searchOptions(bad))
  const text = 'find\n'.repeat(101)
  const p = await run(text)
  assert.equal(p.matches.length,100)
  const last = await run(text,{limit:100,compact:false},p.nextCursor)
  assert.equal(last.matches[0].line,101)
  await assert.rejects(run(text+'changed',undefined,p.nextCursor), {message:pagination.stale})
})

test('page across files without dropping the first match of the next file', async () => {
  const paths = ['z.txt', 'a.txt', 'b.txt']
  for(const f of paths) demo.examples.set(f,'find')
  const list = {entries: new Map(paths.map(f => [f,false])), omitted:0}
  const go = cursor => searchFiles(null,list,literalPattern('find'),'multi',cursor,{limit:2})
  const page = await go()
  assert.deepEqual(page.matches.map(m=>m.path), ['a.txt','b.txt'])
  assert.deepEqual((await go(page.firstCursor)).matches, page.matches)
  assert.deepEqual((await go(page.nextCursor)).matches.map(m=>m.path), ['z.txt'])
})

test('compact viewer and paged search agree across both clipped surrogate pairs', async () => {
  assert.equal(typeof demo.demoExcerpt, 'function')
  const row = 'a'.repeat(40) + '🚀' + 'a'.repeat(76) + 'FIND' + 'b'.repeat(76) + '🚀' + 'b'.repeat(40)
  const text = 'find\r\nblank\r' + row
  const options = Object.freeze({limit:1, compact:true})
  const first = await run(text, options)
  assert.ok(first.nextCursor)
  const last = await run(text, options, first.nextCursor)
  const [hit] = last.matches
  assert.equal(hit.line, 3)
  assert.equal(hit.column,119)
  assert.equal(hit.snippet,'…'+'a'.repeat(76)+'FIND'+'b'.repeat(76)+'…')
  assert.equal(hit.snippet.slice(hit.from,hit.to),'FIND')
  const {snippet,from,to} = hit
  assert.deepEqual(demo.demoExcerpt(hit.path,hit.line,hit.column,4,true),{snippet,from,to})
  assert.equal(last.nextCursor,undefined)
})

test('strict viewer bounds and display cap', () => {
  assert.equal(typeof demo.demoExcerpt, 'function')
  demo.examples.set(path,'💡ok')
  for (const args of [[1,1.1,1],[1,'3',2],[1,3,0.5],[1.1,1,2],[2,1,1],[1,1,9]])
    assert.equal(demo.demoExcerpt(path,...args),undefined)
  assert.equal(demo.demoExcerpt('missing.txt',1,1,1),undefined)
  assert.deepEqual(demo.demoExcerpt(path,1,1,2), {snippet:'💡ok',from:0,to:2})
  assert.equal(excerpt('x'.repeat(160),0,1,true,true).snippet,'x'.repeat(158)+'…')
  assert.equal(excerpt('x'.repeat(250),125,1,undefined).snippet.length,240)
})
`,
}
