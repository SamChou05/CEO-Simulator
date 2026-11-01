import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Codex } from '../server/codex.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, id, makeProject } from '../server/store.mjs'

const cli = `#!/usr/bin/env node
const fs=require('node:fs'),home=process.env.CODEX_HOME
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(id==null)return
  const mode=fs.readFileSync(home+'/mode','utf8')
  fs.appendFileSync(home+'/trace',method+'\\n')
  if(mode==='offline')process.exit(1)
  if(mode==='changed-during-'+method){
    fs.writeFileSync(home+'/mode','replacement')
    console.log(JSON.stringify({method:'account/updated',params:{authMode:'chatgpt'}}))
  }
  let result={}
  if(method==='account/read'){
    const account=mode==='anonymous'?null:mode==='api'?{type:'apiKey'}:{type:'chatgpt',email:mode==='missing'?' ':mode+'@fixture.invalid'}
    result={account,requiresOpenaiAuth:false}
  }
  if(method==='config/read')result={config:{}}
  if(method==='model/list')result={data:[]}
  console.log(JSON.stringify({id,result}))
})
`

function fixture(t, pooled = false) {
  const root = mkdtempSync(join(tmpdir(), 'relay-review-'))
  const previous = process.env.CODEX_BIN
  const accountId = pooled ? 'studio' : 'default'
  const accounts = pooled ? ['default', 'studio'] : ['default']
  const mode = (value) => writeFileSync(join(root, accountId, 'mode'), value)
  for (const name of accounts) {
    mkdirSync(join(root, name))
    writeFileSync(join(root, name, 'mode'), 'original')
    writeFileSync(join(root, name, 'trace'), '')
  }
  const reads = (name = accountId) =>
    readFileSync(join(root, name, 'trace'), 'utf8')
      .split('\n')
      .filter((m) => m === 'account/read').length
  const bin = join(root, 'fake.cjs')
  writeFileSync(bin, cli, { mode: 0o700 })
  process.env.CODEX_BIN = bin
  let db, client, entries
  const stop = async () => {
    if (!db) return
    const exited = entries.filter((e) => e.client.proc).map((e) => once(e.client.proc, 'exit'))
    client.close()
    await Promise.all(exited)
    db.close()
    db = undefined
  }
  t.after(async () => {
    await stop()
    if (previous === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = previous
    rmSync(root, { recursive: true, force: true })
  })
  return async (moved = false) => {
    await stop()
    db = new Store(join(root, 'db'))
    if (!db.load().length) db.save(makeProject('Fixture', '/fixture', 'main'))
    const alternate = join(root, 'moved')
    if (moved) {
      mkdirSync(alternate, { recursive: true })
      writeFileSync(join(alternate, 'mode'), 'original')
    }
    entries = accounts.map((name) => ({
      id: name,
      name,
      client: new Codex({ home: moved && name === 'default' ? alternate : join(root, name) }),
    }))
    client = pooled ? new CodexPool(entries) : entries[0].client
    const c = new Coordinator(db, client)
    const status = () => (pooled ? c.snapshot().accounts.find((a) => a.id === accountId) : c.snapshot())
    const review = () => ({
      type: 'confirmLogin',
      key: id(),
      accountId,
      expectedLoginReview: status().loginReview,
    })
    const reconnect = () => c.action({ type: 'reconnect', key: id() })
    await client.connect()
    return { db, c, status, review, mode, reads, reconnect }
  }
}

test('migrating an older workspace and moving Default both preserve a separate login hold through a failed release', async (t) => {
  const boot = fixture(t)
  const first = await boot()
  first.mode('different')
  await assert.rejects(first.reconnect(), /different login/)
  assert.ok(first.db.hasLoginHold('default'))
  first.mode('original')
  // Simulate a database from before Relay remembered the Default folder.
  first.db.db.exec('DROP TABLE codex_default_home')
  const migrated = await boot()
  const original = migrated.db.defaultHome()
  assert.match(original, /^codex_[a-f0-9]{24}$/)
  assert.ok(migrated.status().loginReview)
  assert.equal(migrated.status().defaultHomeChanged, undefined)
  const moved = await boot(true)
  assert.equal(moved.status().defaultHomeChanged, true)
  assert.equal(moved.status().online, false)
  assert.ok(!JSON.stringify(moved.status()).includes(original))
  moved.db.db.exec(
    "CREATE TRIGGER fail BEFORE DELETE ON codex_login_holds BEGIN SELECT RAISE(ABORT,'private'); END",
  )
  const action = moved.review()
  await assert.rejects(moved.c.action(action), /clear the Codex login hold/)
  assert.equal(moved.db.defaultHome(), original)
  assert.equal(moved.db.hasLoginHold('default'), true)
  assert.equal(moved.status().online, false)
  assert.equal(moved.status().loginReview, action.expectedLoginReview)
  assert.equal(moved.status().defaultHomeChanged, true)
  assert.doesNotMatch(JSON.stringify(moved.status()), /private|@fixture|relay-review-/)
  moved.db.db.exec('DROP TRIGGER fail')
  const restored = await boot()
  assert.equal(restored.status().defaultHomeChanged, undefined)
  assert.equal(restored.status().online, false)
  assert.ok(restored.status().loginReview)
  await assert.rejects(restored.c.action(action), /no longer current/)
  await restored.c.action(restored.review())
  assert.equal(restored.status().signedIn, true)
  assert.equal(restored.db.defaultHome(), original)
  assert.equal(restored.db.hasLoginHold('default'), false)
})

test('a different login leaves only a profile marker across restarts; confirmation is scoped and replay safe', async (t) => {
  const boot = fixture(t, true)
  const first = await boot()
  first.mode('different')
  await first.reconnect()
  assert.equal(first.status().accountChanged, true)
  assert.equal(first.status().loginReview, undefined)
  assert.deepEqual(
    first.db.db
      .prepare('SELECT * FROM codex_login_holds')
      .all()
      .map((r) => ({ ...r })),
    [{ account: 'studio' }],
  )
  const second = await boot()
  const stale = second.review()
  assert.ok(stale.expectedLoginReview)
  await second.reconnect()
  assert.equal(second.status().signedIn, false)
  assert.equal(second.status().accountChanged, true)
  assert.equal(second.reads(), 2)
  const { db, c, status, mode, review, reads } = await boot()
  const action = review()
  assert.notEqual(action.expectedLoginReview, stale.expectedLoginReview)
  assert.equal(c.snapshot().accounts[0].signedIn, true)
  const control = reads('default')
  for (const invalid of [
    stale,
    { ...action, expectedLoginReview: undefined },
    { ...action, accountId: 'default' },
    { ...action, accountId: 'absent' },
    { ...action, project: {} },
    { ...action, project: 'x', login: 'x' },
  ])
    await assert.rejects(c.action(invalid), /login review/)
  assert.equal(reads(), 2)
  mode('original')
  const pending = c.action({ ...action, project: c.projects[0].id })
  const repeat = c.action(action)
  await assert.rejects(c.action(review()), /login review/)
  assert.deepEqual(await Promise.all([pending, repeat]), [undefined, undefined])
  assert.equal(await c.action(action), undefined)
  assert.equal(reads(), 3)
  assert.equal(reads('default'), control)
  assert.equal(status().signedIn, true)
  assert.equal(status().loginReview, undefined)
  assert.equal(db.hasLoginHold('studio'), false)
  const data = JSON.stringify([c.snapshot(), db.load(), db.history(c.projects[0])])
  assert.doesNotMatch(data, /@fixture|loginReview|confirmLogin/)
  assert.ok(!data.includes(action.key) && !data.includes(action.expectedLoginReview))
  const restored = await boot()
  assert.equal(restored.status().signedIn, true)
  await assert.rejects(restored.c.action(action), /login review/)
})

test('a single held profile requires an identified ChatGPT login and durable release before ready', async (t) => {
  const boot = fixture(t)
  const first = await boot()
  first.mode('different')
  await assert.rejects(first.reconnect(), /different login/)
  const { db, c, review, status, mode, reconnect } = await boot()
  const action = review()
  assert.ok(action.expectedLoginReview)
  const ready = t.mock.fn()
  c.client.on('ready', ready)
  await reconnect()
  for (const value of ['offline', 'missing', 'api', 'anonymous']) {
    mode(value)
    await assert.rejects(c.action(action), /verify a ChatGPT login/)
    assert.equal(status().loginReview, action.expectedLoginReview)
    assert.equal(status().signedIn, false)
  }
  mode('original')
  db.db.exec(
    "CREATE TRIGGER fail BEFORE DELETE ON codex_login_holds BEGIN SELECT RAISE(ABORT,'private'); END",
  )
  await assert.rejects(c.action(action), /clear the Codex login hold/)
  assert.match(status().loginReviewError, /storage/)
  assert.equal(status().accountChanged, true)
  assert.equal(status().online, false)
  assert.equal(db.hasLoginHold('default'), true)
  assert.equal(ready.mock.callCount(), 0)
  db.db.exec('DROP TRIGGER fail')
  await c.action(action)
  assert.equal(status().signedIn, true)
  assert.equal(status().loginReview, undefined)
  assert.equal(ready.mock.callCount(), 1)
  assert.equal(status().loginReviewError, undefined)
})

test('a login notice during confirmation keeps the queue held and invalidates consent', async (t) => {
  const boot = fixture(t)
  const first = await boot()
  first.mode('different')
  await assert.rejects(first.reconnect(), /different login/)
  const { db, c, status, review, mode } = await boot()
  const ready = t.mock.fn()
  c.client.on('ready', ready)
  for (const method of ['initialize', 'account/read', 'model/list']) {
    mode('changed-during-' + method)
    const before = review()
    await assert.rejects(c.action(before), /changed during confirmation/)
    assert.ok(status().loginReview)
    assert.notEqual(status().loginReview, before.expectedLoginReview)
    assert.equal(status().signedIn, false)
    assert.equal(db.hasLoginHold('default'), true)
    assert.equal(ready.mock.callCount(), 0)
    await assert.rejects(c.action(before), /no longer current/)
  }
  mode('original')
  await c.action(review())
  assert.equal(db.hasLoginHold('default'), false)
  assert.equal(ready.mock.callCount(), 1)
})

test('failed marker insertion warns even with another profile online and same-process recovery needs no confirmation', async (t) => {
  const { db, c, status, mode, reconnect } = await fixture(t, true)()
  db.db.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON codex_login_holds BEGIN SELECT RAISE(ABORT,'private'); END",
  )
  mode('different')
  await reconnect()
  assert.match(c.snapshot().loginReviewError, /Check storage/)
  assert.equal(status().accountChanged, true)
  assert.equal(status().online, false)
  assert.equal(db.hasLoginHold('studio'), false)
  db.db.exec('DROP TRIGGER fail')
  await reconnect()
  assert.equal(db.hasLoginHold('studio'), true)
  assert.equal(status().loginReview, undefined)
  mode('original')
  await reconnect()
  assert.equal(db.hasLoginHold('studio'), false)
  assert.equal(status().signedIn, true)
  assert.equal(status().accountChanged, undefined)
  assert.equal(c.snapshot().loginReviewError, undefined)
})
