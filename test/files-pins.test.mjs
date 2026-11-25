import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/files/shortcuts.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { fileScope, relativeFile, restoredFiles, restoredLines } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('file shortcut storage rejects damaged and non-relative paths without rewriting valid names', () => {
  const good = ['src/a,b #2.ts', '[a]/中 文.md', 'docs/Report', 'docs/report']
  const invalid = [
    '',
    42,
    {},
    null,
    ['foo.ts'],
    '/outside/file',
    'D:/secret',
    '\\\\share\\doc',
    'foo\\bar',
    '.',
    '../foo',
    'src/../outside',
    'a/..',
    './x',
    'src//x',
    'a/b/',
    '.git/objects/a',
    '.aws/credentials',
    '.npmrc',
    'site/private.pem',
    'scripts/.envrc',
    'folder/passwords.json',
    'ghp_' + 'x'.repeat(36),
    '.GIT /config',
    '.\u200bgit/refs',
    'src/.env.local',
    'src/\u202eexe.txt',
    'x\nread',
    '\udfff',
    'x'.repeat(4097),
    'é'.repeat(2049),
  ]
  for (const item of invalid) assert.equal(relativeFile(item), false, String(item))
  assert.deepEqual(restoredFiles(JSON.stringify([...invalid, ...good, ...good]), 'pins'), good)
  for (const raw of ['{', '{}', 'null', '"filename"', ' '.repeat(65536) + '["a"]'])
    assert.deepEqual(restoredFiles(raw, 'recent'), [])
  const many = Array.from({ length: 35 }, (_, i) => 'folder/' + i)
  assert.deepEqual(restoredFiles(JSON.stringify(many), 'pins'), many.slice(0, 8))
  assert.deepEqual(restoredFiles(JSON.stringify(many), 'recent'), many.slice(0, 6))
})

test('line pins keep literal paths and verified coordinates only', () => {
  const pin = { path: 'src/file name:9#L4', start: 2, end: 4, hash: 'f'.repeat(64) }
  const malformed = [
    null,
    { ...pin, path: 'private/.env.local' },
    { ...pin, hash: 'not a digest' },
    { ...pin, start: 0 },
    { ...pin, end: 1 },
    { ...pin, start: 1.5 },
    { ...pin, end: '4' },
    { ...pin, end: Number.MAX_SAFE_INTEGER + 1 },
  ]
  assert.deepEqual(restoredLines(JSON.stringify([...malformed, { ...pin, text: 'discard' }, pin])), [pin])
  for (const raw of ['[', 'null', '{}', ' '.repeat(65536) + JSON.stringify([pin])])
    assert.deepEqual(restoredLines(raw), [])
  const many = Array.from({ length: 12 }, (_, i) => ({ ...pin, end: i + 4 }))
  assert.deepEqual(restoredLines(JSON.stringify(many)), many.slice(0, 8))
})

test('shortcut identity distinguishes branch, checkout location, owner, project and demo', () => {
  const owner = { id: 'qa', cwd: '/fixture/work' }
  const p = { id: 'p', cwd: '/fixture/main', workers: [owner, { ...owner, id: 'peer' }] }
  const list = { branch: 'main', checkoutId: 'a'.repeat(43) }
  const next = { ...list, checkoutId: 'b'.repeat(43) }
  const original = fileScope(p, 'qa', list)
  assert.equal(fileScope(p, 'qa', next), original)
  for (const target of [
    fileScope({ ...p, id: 'q' }, 'qa', list),
    fileScope({ ...p, demo: true }, 'qa', list),
    fileScope({ ...p, cwd: '/other' }, 'qa', list),
    fileScope({ ...p, workers: [{ ...owner, cwd: '/different' }] }, 'qa', list),
    fileScope(p, '', list),
    fileScope(p, 'peer', list),
    fileScope(p, 'qa', { ...list, branch: 'feature' }),
  ])
    assert.notEqual(target, original)
  for (const branch of ['c0ffee22', 'x'.repeat(256)])
    assert.notEqual(fileScope(p, 'qa', { ...list, branch }), fileScope(p, 'qa', { ...next, branch }))
})
