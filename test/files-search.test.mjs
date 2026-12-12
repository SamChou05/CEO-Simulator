import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { filesAction } from '../server/files/index.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store } from '../server/store.mjs'

const previewBytes = 256 * 1024

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-search-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'example project')
  mkdirSync(cwd)
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=relay@example.org', ...args], {
      cwd,
      env: { HOME: root, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' },
    })
  git('init', '-q', '-b', 'main')
  git('config', 'core.excludesFile', '/dev/null')
  const write = (path, data) => {
    const file = join(cwd, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  const p = { cwd, branch: 'main', workers: [{ id: 'shared' }], calls: {} }
  const search = (query, options) => filesAction(p, { type: 'searchFiles', query, ...options })
  return { root, cwd, p, git, write, search }
}

function assertPartial(result, reason) {
  assert.equal(result.partial, true)
  assert.ok(result.reasons.length > 0)
  assert.ok(result.reasons.every((reason) => typeof reason === 'string' && reason.trim()))
  assert.match(result.reasons.join(' '), reason)
}

test('literal search returns one exact UTF-16 location per matching source line', async (t) => {
  const { cwd, p, git, write, search } = fixture(t)
  const path = 'src/[id].ts'
  write(path, 'staged version')
  git('add', '--all')
  const index = readFileSync(join(cwd, '.git/index'))
  // Lowercasing İ expands to two code units. Coordinates must still index the original line.
  write(path, 'ccc\r\nİ🌕 [C+].* again [C+].*\r[c+].*\nend')
  write('untracked file.md', 'also [c+].* here\n')
  const result = await search('[c+].*')
  assert.equal(result.partial, false)
  assert.deepEqual(result.reasons, [])
  assert.equal(result.scanned, 2)
  assert.equal(result.skipped, 0)
  assert.deepEqual(result.matches, [
    { path, line: 2, column: 5, snippet: 'İ🌕 [C+].* again [C+].*', from: 4, to: 10 },
    { path, line: 3, column: 1, snippet: '[c+].*', from: 0, to: 6 },
    { path: 'untracked file.md', line: 1, column: 6, snippet: 'also [c+].* here', from: 5, to: 11 },
  ])
  assert.deepEqual((await search('[c+].*', { caseSensitive: true })).matches, result.matches.slice(1))
  assert.deepEqual((await search(' [c+].* ')).matches, [
    { ...result.matches[0], column: 4, from: 3, to: 11 },
    { ...result.matches[2], column: 5, from: 4, to: 12 },
  ])
  assert.deepEqual((await search('staged version')).matches, [])
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index)
  assert.deepEqual(p.calls, {})
})

test('long snippets retain the entire match with bounded Unicode-safe context', async (t) => {
  const { write, search } = fixture(t)
  const query = '🪐'.repeat(64)
  const prefix = '日'.repeat(3) + '🌱'.repeat(300)
  const suffix = '🌳'.repeat(300)
  write('example.txt', '\n\n' + prefix + query + suffix)
  const { matches } = await search(query)
  assert.equal(matches.length, 1)
  const { line, column, snippet, from, to } = matches[0]
  assert.equal(line, 3)
  assert.equal(column, prefix.length + 1)
  assert.ok(snippet.length <= 240 && snippet.isWellFormed())
  assert.ok(snippet.startsWith('…') && snippet.endsWith('…'))
  assert.equal(snippet.slice(from, to), query)
})

test('search omits private paths, Git metadata, ignored files, links, binary and sensitive contents', async (t) => {
  const { root, cwd, git, write, search } = fixture(t)
  write('safe.txt', 'needle')
  write('.gitignore', 'ignored/\n')
  write('ignored/hidden.txt', 'needle withheld')
  write('src/.ENV.local', 'needle withheld')
  write('key.pem', 'needle withheld')
  write('access-token.txt', 'needle withheld')
  write('src/ghp_' + 'x'.repeat(36) + '.ts', 'needle withheld')
  write('removed.txt', 'needle withheld')
  git('add', '--all')
  git('config', 'relay.example', 'needle withheld')
  rmSync(join(cwd, 'removed.txt'))
  write('plain.txt', 'needle withheld\n' + 'ghp_' + 'x'.repeat(36))
  write('invalid.dat', Buffer.from('needle withheld\0'))
  writeFileSync(join(root, 'outside'), 'needle withheld')
  symlinkSync(join(root, 'outside'), join(cwd, 'link'))
  writeFileSync(join(root, 'another'), 'needle withheld')
  linkSync(join(root, 'another'), join(cwd, 'hardlink'))
  const paths = (result) => result.matches.map((m) => m.path)
  const result = await search('needle')
  assert.deepEqual(paths(result), ['safe.txt'])
  assert.doesNotMatch(JSON.stringify(result), /withheld|\.ENV|\.pem|plain\.txt|ignored\/|\.git\//)
  assert.equal(result.scanned, 2)
  assert.equal(result.skipped, 9)
  assertPartial(result, /private/i)
  assert.match(result.reasons.join(' '), /binary/i)
  write('.gitignore', 'ignored/\nsafe.txt\n')
  write('new.txt', 'needle')
  assert.deepEqual(paths(await search('needle')), ['new.txt', 'safe.txt'])
  write('.gitignore', 'ignored/\nnew.txt\n')
  assert.deepEqual(paths(await search('needle')), ['safe.txt'])
})

test('search uses raw working tree text without invoking configured Git helpers', async (t) => {
  const { git, cwd, write, search } = fixture(t)
  write('example.txt', 'before')
  git('add', '--all')
  write('.gitattributes', '*.txt filter=probe diff=probe\n')
  git('config', 'filter.probe.clean', 'touch helper-ran; cat')
  git('config', 'diff.probe.textconv', 'touch helper-ran; cat')
  write('example.txt', '--help $HOME [a-z]*\n')
  const { matches } = await search('--help $HOME [a-z]*')
  assert.equal(matches.length, 1)
  assert.equal(matches[0].path, 'example.txt')
  assert.equal(existsSync(join(cwd, 'helper-ran')), false)
})

test('search selects the worker checkout and refuses unknown or unrelated workers', async (t) => {
  const { root, p, git, write, search } = fixture(t)
  write('file.txt', 'needle base')
  git('add', '--all')
  git('commit', '-qm', 'base')
  const linked = join(root, 'linked')
  git('worktree', 'add', '-q', '-b', 'codex/search', linked)
  write('file.txt', 'needle shared')
  writeFileSync(join(linked, 'file.txt'), 'needle isolated')
  const other = fixture(t)
  other.write('file.txt', 'needle unrelated')
  p.workers.push({ id: 'isolated', cwd: linked }, { id: 'other', cwd: other.cwd })
  assert.equal(
    (await search('needle', { worker: 'shared', cwd: other.cwd })).matches[0].snippet,
    'needle shared',
  )
  assert.equal((await search('needle', { worker: 'isolated' })).matches[0].snippet, 'needle isolated')
  for (const worker of ['other', 'unknown', linked, 1]) await assert.rejects(search('needle', { worker }))
})

test('result and per-file limits report partial coverage including searches with no visible matches', async (t) => {
  const { write, search } = fixture(t)
  write('example.txt', 'needle\n'.repeat(100))
  const complete = await search('needle')
  assert.equal(complete.matches.length, 100)
  assert.equal(complete.partial, false)
  write('example.txt', 'needle\n'.repeat(101))
  const limited = await search('needle')
  assertPartial(limited, /100/)
  assert.equal(limited.matches.length, 100)
  assert.equal(limited.matches.at(-1).line, 100)
  write('example.txt', 'first\n' + 'x'.repeat(previewBytes) + 'outside')
  const prefix = await search('first')
  assertPartial(prefix, /256 KiB/)
  assert.equal(prefix.matches.length, 1)
  const beyond = await search('outside')
  assertPartial(beyond, /256 KiB/)
  assert.deepEqual(beyond.matches, [])
  write('example.txt', 'first\n' + ' '.repeat(previewBytes - 14) + 'ghp_' + 'x'.repeat(36))
  const withheld = await search('first')
  assertPartial(withheld, /private/i)
  assert.deepEqual(withheld.matches, [])
})

test('search accounts for bytes discarded by binary detection in the 8 MiB budget', async (t) => {
  const { write, search } = fixture(t)
  const data = Buffer.alloc(previewBytes)
  for (let i = 0; i < 32; i++) write('data-' + i, data)
  write('z-last.txt', 'needle')
  const result = await search('needle')
  assertPartial(result, /8 MiB/)
  assert.deepEqual(result.matches, [])
  assert.equal(result.scanned, 0)
  assert.equal(result.skipped, 33)
})

test('a file count limit bounds search even when entries are empty', async (t) => {
  const { cwd, write, search } = fixture(t)
  for (let i = 0; i < 750; i++) writeFileSync(join(cwd, 'item-' + i), '')
  write('z-last.txt', 'needle')
  const result = await search('needle')
  assertPartial(result, /750/)
  assert.deepEqual(result.matches, [])
  assert.equal(result.scanned, 750)
  assert.equal(result.skipped, 1)
})

test('demo search uses static examples and validates literal query and case options', async () => {
  const p = { demo: true, workers: [] }
  const search = (query, caseSensitive) => filesAction(p, { type: 'searchFiles', query, caseSensitive })
  const result = await search('SESSION FLOW', false)
  assert.equal(result.partial, false)
  assert.deepEqual(result.matches, [
    { path: 'README.md', line: 5, column: 4, snippet: '## Session flow', from: 3, to: 15 },
  ])
  assert.deepEqual((await search('SESSION FLOW', true)).matches, [])
  for (const query of [
    undefined,
    null,
    0,
    ['word'],
    {},
    '',
    '  ',
    'a\nb',
    'a\rb',
    'a\tb',
    'a\0b',
    'a\u007fb',
    'a\u2028b',
    '\ud800',
    'x'.repeat(129),
    '🪐'.repeat(65),
  ])
    await assert.rejects(search(query), 'Expected rejection of ' + JSON.stringify(query))
  for (const option of [null, 0, 'false', [], {}]) await assert.rejects(search('word', option))
})

test('the coordinator never stores or broadcasts repository searches', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const coordinator = new Coordinator(store, new EventEmitter())
  const project = coordinator.projects.find((item) => item.demo)
  const before = store.load()
  coordinator.changed = () => assert.fail('A search must not publish a workspace update')
  const search = (query) =>
    coordinator.action({ project: project.id, key: 'same-key', type: 'searchFiles', query })
  assert.equal((await search('session flow')).matches.length, 1)
  assert.equal((await search('different literal')).matches.length, 0)
  assert.ok(!Object.hasOwn(project.calls, 'action:same-key'))
  assert.deepEqual(store.load(), before)
})

test('concurrent searches are limited and release capacity after an error', async (t) => {
  const { p, write, search } = fixture(t)
  write('note.txt', 'needle')
  const active = Array.from({ length: 4 }, () => search('needle'))
  await assert.rejects(search('needle'), /other searches/i)
  await Promise.all(active)
  await assert.rejects(filesAction({ ...p, cwd: undefined }, { type: 'searchFiles', query: 'needle' }))
  const after = await Promise.all(Array.from({ length: 4 }, () => search('needle')))
  assert.ok(after.every((result) => result.matches.length === 1))
})
