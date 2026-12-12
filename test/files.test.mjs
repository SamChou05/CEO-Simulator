import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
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

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-files-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'project checkout')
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
  const list = (query, worker) => filesAction(p, { type: 'listFiles', query, worker })
  const read = (path, worker) => filesAction(p, { type: 'readFile', path, worker })
  return { root, cwd, p, git, write, list, read }
}

test('file navigation includes tracked and nonignored paths and reads literal working tree names', async (t) => {
  const { cwd, p, git, write, list, read } = fixture(t)
  assert.deepEqual((await list()).files, [])
  write('src/[id].tsx', 'staged')
  write('src/i.tsx', 'other')
  git('add', '--all')
  write('src/[id].tsx', 'unstaged\r\n')
  write('new file.md', '# Hello')
  write('--help', 'literal')
  write('.gitignore', 'ignored/\n')
  write('ignored/file.ts', 'hidden')
  const index = readFileSync(join(cwd, '.git/index'))
  const { branch, files, truncated, total } = await list()
  assert.equal(branch, 'main')
  assert.equal(truncated, false)
  assert.equal(total, 5)
  assert.deepEqual(Object.fromEntries(files.map((f) => [f.path, f.untracked])), {
    'src/[id].tsx': false,
    'src/i.tsx': false,
    'new file.md': true,
    '--help': true,
    '.gitignore': true,
  })
  assert.deepEqual((await list('  SRC/[ID]  ')).files, [{ path: 'src/[id].tsx', untracked: false }])
  git('config', 'filter.unavailable.required', 'true')
  write('.gitattributes', '*.tsx filter=unavailable\n')
  assert.equal((await list('.tsx')).total, 2)
  assert.equal((await read('src/[id].tsx')).text, 'unstaged\r\n')
  assert.equal((await read('--help')).text, 'literal')
  assert.equal((await read('new file.md')).text, '# Hello')
  write('new file.md', '# Changed')
  assert.equal((await read('new file.md')).text, '# Changed')
  write('.gitignore', 'ignored/\nnew file.md\n')
  await assert.rejects(read('new file.md'))
  await assert.rejects(read('ignored/file.ts'))
  assert.deepEqual(readFileSync(join(cwd, '.git/index')), index)
  assert.deepEqual(p.calls, {})
})

test('worker selection requires a registered worktree and rejects missing or unrelated checkouts', async (t) => {
  const { root, p, git, write, list, read } = fixture(t)
  write('app.ts', 'original')
  git('add', '--all')
  git('commit', '-qm', 'base')
  const linked = join(root, 'linked')
  git('worktree', 'add', '-q', '-b', 'codex/feature', linked)
  write('app.ts', 'shared changes')
  writeFileSync(join(linked, 'isolated.ts'), 'local changes')
  const unrelated = fixture(t)
  unrelated.write('app.ts', 'other repository')
  p.workers.push({ id: 'isolated', cwd: linked }, { id: 'other', cwd: unrelated.cwd })
  assert.equal((await list('', 'isolated')).branch, 'codex/feature')
  assert.equal((await read('app.ts', 'shared')).text, 'shared changes')
  const override = await filesAction(p, { type: 'readFile', cwd: unrelated.cwd, path: 'app.ts' })
  assert.equal(override.text, 'shared changes')
  assert.equal((await read('app.ts', 'isolated')).text, 'original')
  assert.equal((await read('isolated.ts', 'isolated')).text, 'local changes')
  await assert.rejects(read('isolated.ts', ''))
  for (const worker of ['other', 'unknown', linked]) {
    await assert.rejects(list('', worker))
    await assert.rejects(read('app.ts', worker))
  }
  const alias = join(root, 'alias')
  symlinkSync(unrelated.cwd, alias)
  for (const directory of [join(root, 'missing'), alias]) {
    p.cwd = directory
    await assert.rejects(list())
    await assert.rejects(read('app.ts'))
  }
})

test('private paths, metadata, aliases, traversal and secret contents are unavailable', async (t) => {
  const { cwd, p, git, write, list, read } = fixture(t)
  const hidden = ['.env', 'api/.ENV.local', '.npmrc', '.ssh/id_ed25519', 'server.pem', 'credentials.json']
  for (const path of hidden) write(path, 'private')
  git('add', '--all')
  write('src/main.ts', 'export {}')
  assert.deepEqual((await list()).files, [{ path: 'src/main.ts', untracked: true }])
  const key = 'PRIVATE KEY'
  write('plain.txt', `-----BEGIN ${key}-----\nexample\n-----END ${key}-----`)
  for (const path of [
    ...hidden,
    'plain.txt',
    '.git/config',
    '.GIT/HEAD',
    'src/../.git/HEAD',
    '../project checkout/src/main.ts',
    join(cwd, 'src/main.ts'),
    'src//main.ts',
    'src/./main.ts',
    'src/main.ts\0',
    'src/*',
    'src',
    '',
    undefined,
    ['src/main.ts'],
  ])
    await assert.rejects(read(path), 'Expected rejection of ' + JSON.stringify(path))
  await assert.rejects(list('a'.repeat(4097)))
  await assert.rejects(filesAction(p, { type: 'writeFile', path: 'src/main.ts' }))
})

test('a tracked path replaced by a symlink or hardlink cannot expose another file', async (t) => {
  const { root, cwd, git, write, list, read } = fixture(t)
  write('src/file.txt', 'before')
  write('link', 'before')
  git('add', '--all')
  assert.equal((await list()).total, 2)
  writeFileSync(join(root, 'file.txt'), 'outside')
  rmSync(join(cwd, 'src'), { recursive: true })
  rmSync(join(cwd, 'link'))
  symlinkSync(root, join(cwd, 'src'))
  symlinkSync(join(root, 'file.txt'), join(cwd, 'link'))
  writeFileSync(join(root, 'other.txt'), 'outside')
  linkSync(join(root, 'other.txt'), join(cwd, 'another'))
  assert.deepEqual((await list()).files, [])
  await assert.rejects(read('src/file.txt'))
  await assert.rejects(read('link'))
  await assert.rejects(read('another'))
})

test('text previews are bounded without splitting UTF-8 or exposing binary contents', async (t) => {
  const { write, read } = fixture(t)
  const cap = 256 * 1024
  const data = 'x'.repeat(cap - 1) + 'サンプル'
  write('large.txt', data)
  const preview = await read('large.txt')
  assert.equal(preview.path, 'large.txt')
  assert.equal(preview.size, Buffer.byteLength(data))
  assert.equal(preview.truncated, true)
  assert.equal(preview.binary, false)
  assert.equal(preview.text.length, cap - 1)
  assert.ok(data.startsWith(preview.text))
  // A recognizable credential can straddle the byte limit.
  write('large.txt', ' '.repeat(cap - 8) + 'ghp_' + 'x'.repeat(36))
  await assert.rejects(read('large.txt'))
  write('empty', '')
  assert.equal((await read('empty')).truncated, false)
  for (const bytes of [
    [65, 0, 10],
    [65, 255, 10],
  ]) {
    write('binary', Buffer.from(bytes))
    const binary = await read('binary')
    assert.equal(binary.binary, true)
    assert.equal(binary.text, '')
  }
})

test('file search filters all candidates before limiting results', async (t) => {
  const { cwd, write, list, read } = fixture(t)
  for (let i = 0; i < 2000; i++) writeFileSync(join(cwd, 'item-' + i), '')
  write('z-last.ts', 'last')
  const first = await list()
  assert.equal(first.truncated, true)
  assert.equal(first.files.length, 2000)
  assert.equal(first.total, 2001)
  assert.ok(!first.files.some((f) => f.path === 'z-last.ts'))
  const filtered = await list('Z-LAST')
  assert.equal(filtered.truncated, false)
  assert.deepEqual(filtered.files, [{ path: 'z-last.ts', untracked: true }])
  assert.equal((await read('z-last.ts')).text, 'last')
})

test('file explorer demo serves only built-in examples without a checkout', async () => {
  const p = { demo: true, workers: [], branch: 'main' }
  const { files } = await filesAction(p, { type: 'listFiles' })
  assert.ok(files.length > 1)
  const read = (path) => filesAction(p, { type: 'readFile', path })
  assert.ok((await read('README.md')).text.length > 0)
  await assert.rejects(read('../README.md'))
  await assert.rejects(read('not-an-example'))
})
