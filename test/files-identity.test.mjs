import assert from 'node:assert/strict'
import { renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { filesAction } from '../server/files/index.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const path = 'orders.ts'
const read = { type: 'readFile', path }
const search = { type: 'searchFiles', query: 'needle' }
const list = { type: 'listFiles' }

function fixture(t) {
  const cwd = temporaryRepository(t)
  writeFileSync(join(cwd, path), 'needle\noriginal')
  return { id: 'orders-project', cwd, workers: [{ id: 'first' }, { id: 'second' }] }
}

async function stale(project, action) {
  await assert.rejects(filesAction(project, action), (error) => {
    assert.match(error.message, /Refresh the file list/)
    assert.doesNotMatch(error.message, /relay-fixture-|orders\.ts|fix-orders|replacement|needle/)
    return true
  })
}

for (const replace of [false, true]) {
  const change = replace ? 'replacing a repository at the same path and branch' : 'switching branches'
  test(change + ' requires a fresh file list before retrying a search or opening a hit', async (t) => {
    const project = fixture(t)
    const { cwd } = project
    const { checkoutId } = await filesAction(project, list)
    const result = await filesAction(project, { ...search, checkoutId })
    assert.equal(result.matches[0].path, path)

    // The matched line and file name survive both changes.
    if (!replace) {
      writeFileSync(join(cwd, '.git/HEAD'), 'ref: refs/heads/fix-orders\n')
    } else {
      const replacement = temporaryRepository(t)
      renameSync(cwd, join(temporaryRepository(t), 'old'))
      renameSync(replacement, cwd)
    }
    writeFileSync(join(cwd, path), 'needle\nreplacement')
    for (const action of [search, read, { ...list, query: 'orders' }])
      await stale(project, { ...action, checkoutId })

    const fresh = await filesAction(project, list)
    assert.equal(fresh.branch, replace ? 'main' : 'fix-orders')
    assert.notEqual(fresh.checkoutId, checkoutId)
    const preview = await filesAction(project, { ...read, checkoutId: fresh.checkoutId })
    assert.equal(preview.text, 'needle\nreplacement')
  })
}

test('a branch and detached heads with identical short labels are different checkouts', async (t) => {
  const project = fixture(t)
  const head = join(project.cwd, '.git/HEAD')
  // Only temporary metadata changes. No commits or object reads are needed.
  writeFileSync(head, 'ref: refs/heads/deadbeef\n')
  let current = await filesAction(project, list)
  for (const suffix of ['0', '1']) {
    writeFileSync(head, 'deadbeef' + suffix.repeat(32) + '\n')
    await stale(project, { ...read, checkoutId: current.checkoutId })
    current = await filesAction(project, list)
    assert.equal(current.branch, 'deadbeef')
    assert.equal(
      (await filesAction(project, { ...read, checkoutId: current.checkoutId })).text,
      'needle\noriginal',
    )
  }
})

test('file list identity is opaque and bound to the selected project and worker, even in a shared checkout', async (t) => {
  const project = fixture(t)
  const worker = 'first'
  const { checkoutId } = await filesAction(project, { ...list, worker })
  assert.equal(typeof checkoutId, 'string')
  assert.ok(checkoutId.length)
  assert.doesNotMatch(checkoutId, /relay-fixture-|orders-project|refs\/heads/)
  const filtered = await filesAction(project, { ...list, worker, checkoutId, query: 'orders' })
  assert.equal(filtered.checkoutId, checkoutId)
  assert.equal(filtered.files[0].path, path)
  for (const invalid of [null, false, '', [], {}, checkoutId + 'x'])
    await stale(project, { ...read, worker, checkoutId: invalid })
  await stale(project, { ...search, worker: 'second', checkoutId })
  await stale(project, { ...read, checkoutId })
  await stale({ ...project, id: 'other' }, { ...read, worker, checkoutId })

  writeFileSync(join(project.cwd, path), 'edited')
  assert.equal((await filesAction(project, { ...read, worker, checkoutId })).text, 'edited')
  assert.equal((await filesAction(project, { ...search, worker, checkoutId })).matches.length, 0)
  writeFileSync(join(project.cwd, '.gitignore'), path + '\n')
  await assert.rejects(filesAction(project, { ...read, worker, checkoutId }), /unavailable/)
})

test('an in-flight preview cannot follow a worker who changed checkout', async (t) => {
  const project = fixture(t)
  const worker = 'first'
  const { checkoutId } = await filesAction(project, { ...list, worker })
  const other = temporaryRepository(t)
  const pending = filesAction(project, { ...read, worker, checkoutId })
  project.workers[0].cwd = other
  await assert.rejects(pending)
})

test('demo file lists support checked reads and searches without accessing a checkout', async () => {
  const project = { id: 'example', demo: true, workers: [] }
  const { checkoutId } = await filesAction(project, list)
  assert.equal(typeof checkoutId, 'string')
  const result = await filesAction(project, { ...search, query: 'createSession', checkoutId })
  const preview = await filesAction(project, { ...read, path: result.matches[0].path, checkoutId })
  assert.match(preview.text, /createSession/i)
  await stale(project, { ...search, checkoutId: checkoutId + 'x' })
})
