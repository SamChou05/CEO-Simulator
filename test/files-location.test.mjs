import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/files/location.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { parseLocation, lineTarget, resolveLocation } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('parse suffixes without altering Git path spelling or choosing a file', () => {
  const path = 'src/章 #2.ts'
  const single = { path, start: 42, end: 42 }
  assert.deepEqual(parseLocation(path), [])
  assert.deepEqual(parseLocation(path + ':42'), [single])
  assert.deepEqual(parseLocation(path + '#L42'), [single])
  assert.deepEqual(parseLocation(path + '#L42-L54'), [{ ...single, end: 54 }])
  assert.deepEqual(parseLocation(path + ':042:7'), [
    { ...single, column: 7 },
    { path: path + ':042', start: 7, end: 7 },
  ])
  assert.deepEqual(parseLocation('main.ts:3:4'), [
    { path: 'main.ts', start: 3, end: 3, column: 4 },
    { path: 'main.ts:3', start: 4, end: 4 },
  ])
  assert.equal(parseLocation('文'.repeat(254) + ':1').length, 1)
  assert.deepEqual(parseLocation('文'.repeat(255) + ':1'), [])
})

test('reject unsafe raw input and private or malformed stripped paths', () => {
  for (const input of [
    '',
    null,
    ':1',
    'A:42',
    '/src/main:3',
    'src/../main:3',
    'src//main:3',
    'src\\main:3',
    'https://example.org/main#L1',
    'file:/src/main:4',
    'vscode:src/main:4',
    '.git/config:5',
    '.git#L2',
    '.env:2:3',
    'src/key.pem:4',
    'src/..:2',
    'src/\u202efile:1',
    'foo\rbar:1',
    'foo\tbar:1',
    'foo:1\n',
    'foo\u0000:1',
    'src/main:-2:3',
    'src/main::3',
    'src/main:1.5:3',
    'src/main:2:3:4',
    'foo:0',
    'foo:-2',
    'foo:1.5',
    'foo:0:2',
    'foo:3:0',
    'foo:2:3x',
    'foo:2:',
    'foo#L0',
    'foo#L3-L2',
    'foo#L3-4',
    'foo#L3-L',
    'foo#L42 ',
    'foo:9007199254740992',
    'foo:2:9007199254740992',
    'foo#L2-L9007199254740992',
  ])
    assert.deepEqual(parseLocation(input), [], String(input))
})

test('line targets require a complete range in the current preview', () => {
  const lines = ['top', '', 'last']
  const target = (address, partial = false) =>
    lineTarget(parseLocation('src/main' + address)[0], lines, partial)
  assert.deepEqual(target('#L1-L3'), { line: 3, rangeStart: 1 })
  assert.deepEqual(target(':2', true), { line: 2, rangeStart: 2 })
  assert.equal(target('#L1-L3', true), undefined)
  assert.equal(target(':3:1', true), undefined)
  assert.equal(target(':4'), undefined)
  assert.equal(target(':2:1'), undefined)
  assert.equal(lineTarget(parseLocation('main:1')[0], [], false), undefined)
})

test('columns are one-based UTF-16 positions highlighting a whole code point', () => {
  const column = (n) => lineTarget(parseLocation('main:2:' + n)[0], ['top', 'a🌏é'], false)
  const base = { line: 2, rangeStart: 2 }
  assert.deepEqual(column(1), { ...base, from: 0, to: 1 })
  assert.deepEqual(column(2), { ...base, from: 1, to: 3 })
  assert.equal(column(3), undefined)
  assert.deepEqual(column(4), { ...base, from: 3, to: 4 })
  assert.equal(column(5), undefined)
})

test('resolve only exact paths, rechecking explicit choices and capped lists', async () => {
  const input = 'src/main.ts:7:3'
  const options = parseLocation(input)
  const list = (paths, truncated = false) => ({ files: paths.map((path) => ({ path })), truncated })
  const resolve = (lookup, choice) => resolveLocation(input, options, lookup, choice)
  const both = () => list(options.map((item) => item.path))
  assert.deepEqual(await resolve(both), { options })
  for (const item of options) {
    const expected = { path: item.path, location: item }
    assert.deepEqual(await resolve(both, item), expected)
    assert.deepEqual(await resolve(() => list([item.path, input + '0'])), expected)
    await assert.rejects(
      resolve(() => list([input]), item),
      /full name/,
    )
  }
  await assert.rejects(
    resolve(() => list([options[0].path]), options[1]),
    /No exact/,
  )
  await assert.rejects(
    resolve(() => list(['Src/main.ts', input + '0'])),
    /No exact/,
  )
  const queries = []
  assert.deepEqual(
    await resolve((query) => {
      queries.push(query)
      return query === input ? list([input]) : list([options[0].path], true)
    }),
    { path: input },
  )
  assert.deepEqual(queries, ['src/main.ts', input])
  await assert.rejects(
    resolve(() => list([], true)),
    /Too many/,
  )
  await assert.rejects(
    resolve(() => {
      throw new Error('Checkout changed')
    }),
    /Checkout changed/,
  )
})
