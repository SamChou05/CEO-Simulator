import assert from 'node:assert/strict'
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function fixture(t) {
  const cwd = temporaryRepository(t)
  const project = { id: 'p', cwd, workers: [{ id: 'a' }, { id: 'b' }] }
  const write = (path, text = 'needle') => {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  const search = (scope, options) =>
    filesAction(project, { type: 'searchFiles', query: 'needle', scope, ...options })
  return { cwd, write, search, project }
}

const paths = (result) => result.matches.map((hit) => hit.path)
function continuation(page) {
  assert.equal(page.partial, true)
  assert.equal(typeof page.nextCursor, 'string')
  assert.ok(page.nextCursor.length > 0)
  return page.nextCursor
}

test('a literal scope selects only a file or its folder tree, including Git metacharacters', async (t) => {
  const { write, search } = fixture(t)
  const inside = ['src/*.ts', 'src/--help', 'src/[a].ts', 'src/a.ts', 'src/sub/file.ts']
  for (const path of [...inside, 'src-old/file.ts', 'elsewhere/.env']) write(path)
  const result = await search('src')
  assert.deepEqual(paths(result), inside)
  assert.equal(result.scanned, inside.length)
  assert.equal(result.skipped, 0)
  assert.equal(result.partial, false)
  assert.deepEqual(paths(await search('src/')), inside)
  for (const file of inside) assert.deepEqual(paths(await search(file)), [file])
  for (const scope of ['src/a.ts/', 'src/?.ts', 'missing', 'sr'])
    assert.deepEqual(paths(await search(scope)), [])
  assert.deepEqual(paths(await search('')), paths(await search()))
})

test('search cannot follow scoped links or reveal ignored, private or sensitive content', async (t) => {
  const { cwd, write, search } = fixture(t)
  const outside = temporaryRepository(t)
  writeFileSync(join(outside, 'hidden.txt'), 'needle withheld')
  write('.gitignore', 'src/ignored/\n')
  write('src/ignored/file.ts', 'needle withheld')
  write('src/.env.local', 'needle withheld')
  write('src/config.ts', 'needle withheld\nghp_' + 'x'.repeat(32))
  write('src/ok.ts')
  symlinkSync(outside, join(cwd, 'src', 'linked'))
  symlinkSync(join(outside, 'hidden.txt'), join(cwd, 'src', 'file.ts'))
  for (const scope of ['src/', 'src/ignored', 'src/linked/', 'src/file.ts', 'src/config.ts']) {
    const result = await search(scope)
    assert.deepEqual(paths(result), scope === 'src/' ? ['src/ok.ts'] : [])
    assert.doesNotMatch(JSON.stringify(result), /withheld|ghp_|\.env|hidden\.txt/)
  }
})

test('demo scope keeps literal case controls and rejects unsafe paths and malformed cursors', async () => {
  const search = (scope, options) =>
    filesAction(
      { id: 'demo', demo: true, workers: [] },
      { type: 'searchFiles', query: 'CREATESESSION', scope, ...options },
    )
  const result = await search('src/')
  assert.deepEqual(paths(result), ['src/session.ts'])
  assert.deepEqual(paths(await search('src/', { caseSensitive: true })), [])
  assert.equal((await search('src/session.ts')).scanned, 1)
  assert.equal((await search('src/session.ts/')).scanned, 0)
  for (const scope of [
    null,
    4,
    [],
    {},
    ' ',
    '/',
    '.',
    '..',
    './src',
    'src/../tests',
    'src//',
    'src//types',
    '/src',
    'C:/src',
    'src\\types',
    'src\0types',
    'src\n',
    'src\u202e',
    '\ud800',
    '.git',
    'src/.ENV',
    'private-key.pem',
    'a'.repeat(4097),
  ])
    await assert.rejects(search(scope), JSON.stringify(scope))
  for (const cursor of [null, 0, [], {}, 'invalid', 'x'.repeat(16384)])
    await assert.rejects(search('src', { cursor }))
})

test('cursor resumes mid-file on exact UTF-16 lines and does not skip a following file', async (t) => {
  const { write, search } = fixture(t)
  write('src/a', Array(200).fill('🌲 needle needle').join('\rno match\r\n'))
  write('src/b', 'needle')
  write('src-other/c', 'needle')
  const first = await search('src/')
  assert.equal(typeof first.firstCursor, 'string')
  const second = await search('src/', { cursor: continuation(first) })
  const last = await search('src/', { cursor: continuation(second) })
  assert.equal(first.matches.length, 100)
  assert.equal(second.matches.length, 100)
  const hits = [...first.matches, ...second.matches]
  assert.deepEqual(
    hits.map((m) => m.line),
    Array.from({ length: 200 }, (_, i) => 2 * i + 1),
  )
  assert.ok(hits.every((m) => m.path === 'src/a' && m.column === 4))
  assert.deepEqual(paths(last), ['src/b'])
  assert.equal(last.nextCursor, undefined)
})

test('continuation requires the same search, checkout, inventory and partially read file', async (t) => {
  const { write, search } = fixture(t)
  const original = 'needle\n'.repeat(101)
  write('src/middle', original)
  const next = async () => continuation(await search('src', { worker: 'a' }))
  const resume = (cursor, options = {}) => search('src', { worker: 'a', cursor, ...options })
  const { firstCursor, nextCursor: cursor } = await search('src', { worker: 'a' })
  for (const changed of [{ query: 'other' }, { caseSensitive: true }, { worker: 'b' }, { scope: '' }])
    await assert.rejects(resume(cursor, changed))
  assert.deepEqual(
    (await resume(cursor)).matches.map((hit) => hit.line),
    [101],
  )
  write('src/middle', original.replace('needle', 'NEEDLE'))
  await assert.rejects(resume(cursor))
  const changed = await next()
  write('src/before')
  await assert.rejects(resume(changed))
  const added = await next()
  // Only the disposable repository's unborn branch changes.
  write('.git/HEAD', 'ref: refs/heads/other\n')
  await assert.rejects(resume(added))
  await assert.rejects(resume(firstCursor))
})

test('a checkout replacement invalidates both forward and backward pages at an identical path', async (t) => {
  const { cwd, write, search, project } = fixture(t)
  const other = temporaryRepository(t)
  project.workers.push({ id: 'unrelated', cwd: other })
  write('src/same', 'needle\n'.repeat(101))
  await assert.rejects(search('src', { worker: 'unrelated' }))
  const { firstCursor, nextCursor } = await search('src')
  await assert.rejects(search('src', { cursor: '1' + nextCursor.slice(1) }))
  // Keep the same branch, file names and file contents. Replace only the
  // temporary repository metadata, without changing any real checkout.
  renameSync(join(cwd, '.git'), join(other, 'saved'))
  renameSync(join(other, '.git'), join(cwd, '.git'))
  for (const cursor of [firstCursor, nextCursor]) await assert.rejects(search('src', { cursor }))
  assert.equal((await search('src')).matches.length, 100)
})

test('scoped continuation advances after 750 empty files even with a large path listing', async (t) => {
  const { write, search } = fixture(t)
  for (let i = 0; i < 750; i++) write('src/' + 'a'.repeat(96) + i, '')
  write('src/z')
  write('before/outside')
  const page = await search('src/')
  assert.equal(page.scanned, 750)
  assert.deepEqual(page.matches, [])
  assert.match(page.reasons.join(' '), /750/)
  const last = await search('src/', { cursor: continuation(page) })
  assert.deepEqual(paths(last), ['src/z'])
  assert.equal(last.nextCursor, undefined)
})

test('byte-limit continuation starts with the file that did not fit in the previous page', async (t) => {
  const { write, search } = fixture(t)
  const binary = Buffer.alloc(256 * 1024)
  for (let i = 0; i < 32; i++) write('src/bin' + i, binary)
  write('src/z')
  const first = await search('src')
  assert.deepEqual(first.matches, [])
  assert.match(first.reasons.join(' '), /8 MiB/)
  const last = await search('src', { cursor: continuation(first) })
  assert.deepEqual(paths(last), ['src/z'])
  assert.equal(last.nextCursor, undefined)
})
