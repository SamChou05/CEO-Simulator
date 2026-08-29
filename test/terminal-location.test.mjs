import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { filesAction } from '../server/files/index.mjs'
import { checkoutChanged } from '../server/files/scope.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/terminal/location.ts', import.meta.url))],
  format: 'esm',
  bundle: true,
  write: false,
})
const { terminalAddress, terminalFile } = await import(
  'data:text/javascript,' + encodeURIComponent(outputFiles[0].text)
)

test('terminal accepts one complete, unmodified location with a safe relative path', () => {
  for (const text of [
    'README.md:1',
    '@app/[id]/文_e\u0301+2.ts:42:3',
    'a-b/文#L2-L9',
    '文'.repeat(254) + ':1',
  ])
    assert.equal(terminalAddress(text), text)
  for (const text of [
    '',
    'file.ts',
    '文'.repeat(255) + ':1',
    ' main:2',
    'main:2 ',
    'main:2\n',
    'src/a b:2',
    'main:2\nother:3',
    'main:2 other:3',
    'main:2,other:3',
    'src/\u202efile.ts:3',
    'src/main:0',
    'main#L2-L1',
    'src/name#L2:3',
    '../main:2',
    '/main:2',
    'C:\\src\\main:2',
    'https://example.org/app.ts:2',
    '.env:3:2',
    '.git/config:3',
    'src/key.pem#L1',
  ])
    assert.equal(terminalAddress(text), undefined, JSON.stringify(text))
  for (const char of '!$%&(){};|<>,?*~^=:"\'\x60')
    assert.equal(terminalAddress('src/a' + char + 'b:2'), undefined, char)
})

const root = '/fixture/project'
const solo = { id: 'solo', cwd: '/fixture/isolated', branch: 'feature/test' }
const shared = { id: 'shared' }
const project = { id: 'p', cwd: root, branch: 'main', workers: [solo, shared] }
const catalog = { root, cwd: solo.cwd, branch: solo.branch }
const checkoutId = 'q'.repeat(43)
const path = 'src/app.ts'
const input = path + ':42:3'

function request({
  p = project,
  worker = solo.id,
  scope = catalog,
  text = input,
  paths = [path],
  listing = {},
} = {}) {
  const calls = []
  const panel = terminalFile(p, worker, scope, text, async (type, data) => {
    calls.push([type, data])
    const files = paths.map((path) => ({ path, untracked: false }))
    return { files, total: files.length, truncated: false, checkoutId, branch: solo.branch, ...listing }
  })
  return { calls, panel }
}

test('only list the candidate path in the selected checkout and retain the intended assignee', async () => {
  for (const [worker, text, expected] of [
    [solo.id, input, { path, start: 42, end: 42, column: 3 }],
    [shared.id, path + '#L7-L12', { path, start: 7, end: 12 }],
    ['', path + ':3', { path, start: 3, end: 3 }],
  ]) {
    const isolated = worker === solo.id
    const scope = isolated ? catalog : { root, cwd: root, branch: project.branch }
    const { panel, calls } = request({
      worker,
      scope,
      text,
      listing: { branch: scope.branch },
      paths: ['archive/' + path, 'src/App.ts', path],
    })
    const result = await panel
    assert.deepEqual(calls, [['listFiles', { worker: isolated ? worker : '', query: path }]])
    assert.equal(result.kind, 'files')
    assert.equal(result.worker, worker || undefined)
    assert.equal(result.file, path)
    assert.equal(result.terminalLocation.checkoutId, checkoutId)
    assert.equal(result.terminalLocation.branch, scope.branch)
    assert.deepEqual(result.terminalLocation.location, expected)
  }
})

test('invalid selection and stale or ambiguous checkout identities never trigger a lookup', async () => {
  for (const options of [
    { text: 'error: ' + input },
    { text: '.env:1' },
    { worker: 'missing' },
    { p: { ...project, demo: true } },
    { p: { ...project, id: '' } },
    { p: { ...project, cwd: undefined } },
    { p: { ...project, workers: [{ ...solo, archived: true }] } },
    { p: { ...project, workers: [solo, { ...solo, archived: true }] } },
    { scope: { ...catalog, root: '/elsewhere' } },
    { scope: { ...catalog, cwd: root } },
    { scope: { ...catalog, branch: 'other' } },
    ...['', 'deadbeef', 'a'.repeat(256)].map((branch) => ({
      p: { ...project, branch },
      worker: '',
      scope: { root, cwd: root, branch },
    })),
  ]) {
    const { calls, panel } = request(options)
    await assert.rejects(panel, Error, JSON.stringify(options))
    assert.deepEqual(calls, [], JSON.stringify(options))
  }
})

test('reject case mismatches, ambiguity, literal shadows and unverified listings without retries', async () => {
  const longer = path + ':42'
  for (const options of [
    { paths: [] },
    { paths: ['src/App.ts', 'archive/' + path] },
    { paths: [longer] },
    { paths: [path, path] },
    { paths: [path, longer] },
    { paths: [path, input] },
    { text: path + '#L2-L5', paths: [path, path + '#L2-L5'] },
    { listing: { truncated: true, total: 2001 } },
    { listing: { branch: 'moved' } },
    { listing: { checkoutId: 'invalid' } },
    { listing: { checkoutId: undefined } },
  ]) {
    const { calls, panel } = request(options)
    await assert.rejects(panel, Error, JSON.stringify(options))
    assert.deepEqual(calls, [['listFiles', { worker: solo.id, query: path }]])
  }
})

test('real Files checks apply to the shared agent and its exact verified checkout', async (t) => {
  const cwd = temporaryRepository(t)
  const next = temporaryRepository(t)
  for (const dir of [cwd, next]) {
    mkdirSync(join(dir, 'src'))
    writeFileSync(join(dir, path), dir === cwd ? 'original' : 'replacement')
  }
  writeFileSync(join(cwd, '.gitignore'), 'src/ignored.ts\n')
  writeFileSync(join(cwd, 'src/ignored.ts'), 'ignored')
  const p = { ...project, cwd, workers: [shared] }
  const scope = { root: cwd, cwd, branch: p.branch }
  const act = (type, params) => filesAction(p, { type, ...params })
  const inspect = (text) => terminalFile(p, shared.id, scope, text, act)
  await assert.rejects(inspect('src/ignored.ts:1'), /unavailable/)
  const panel = await inspect(path + ':1')
  assert.equal(panel.worker, shared.id)
  const request = { path, worker: '', checkoutId: panel.terminalLocation.checkoutId }
  assert.equal((await act('readFile', request)).text, 'original')
  p.cwd = next
  await assert.rejects(act('readFile', request), { message: checkoutChanged })
})
