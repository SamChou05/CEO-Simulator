// Real queue, SQLite and Codex transport, with an isolated local CLI stub.
// Record synthetic markers only. Never read credentials or call a provider.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { configuredAccounts } from '../server/accounts/config.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { completionEndpoints } from '../server/completion-address.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { replyAddress } from '../server/reply-address.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const stub = `#!/usr/bin/env node
const fs=require('node:fs'),home=process.env.CODEX_HOME||process.env.HOME+'/.codex'
const {randomUUID}=require('node:crypto')
if(process.env.FIXTURE_BOOT==='create'&&!fs.existsSync(home)){
  fs.mkdirSync(home)
  fs.writeFileSync(home+'/label','initial')
}
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params,result:reply,error}=JSON.parse(line)
  if(id==null)return
  if(!fs.existsSync(home)){
    if(process.env.FIXTURE_BOOT!=='signed-out')process.exit(1)
    const result=method==='account/read'?{account:null,requiresOpenaiAuth:true}:{}
    console.log(JSON.stringify({id,result}))
    return
  }
  const tags=JSON.stringify(params??reply??{}).match(/FIXTURE_[A-Z]+/g)??[]
  if(!method){
    const entry={method:'response',tags,declined:reply?.action==='decline',code:error?.code}
    fs.appendFileSync(home+'/calls',JSON.stringify(entry)+'\\n')
    return
  }
  fs.appendFileSync(home+'/calls',JSON.stringify({method,thread:params?.threadId,tags})+'\\n')
  let result={}
  if(method==='account/read')result={account:{type:'chatgpt',email:fs.readFileSync(home+'/label','utf8')+'@fixture.invalid'}}
  if(method==='config/read')result={config:{}}
  if(method==='model/list')result={data:[]}
  if(method==='thread/start'||method==='thread/resume')result={thread:{id:params.threadId||randomUUID(),status:{type:'idle'}}}
  if(method==='turn/start')result={turn:{id:randomUUID()}}
  // Swap the folder between computing a response and returning it, without timing races.
  const swap=home+'/swap-'+method.replace('/','-')
  if(fs.existsSync(swap)){
    const replacement=fs.readFileSync(swap,'utf8')
    fs.renameSync(home,home+'-old')
    fs.symlinkSync(replacement,home,'dir')
  }
  console.log(JSON.stringify({id,result}))
  if(method==='fixture/request')console.log(JSON.stringify(params))
})
`

const calls = (home) =>
  readFileSync(join(home, 'calls'), 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse)
const turns = (home) => calls(home).filter(({ method }) => method === 'turn/start')

async function until(check) {
  for (let i = 0; i < 300; i++) {
    if (check()) return
    await delay(10)
  }
  assert.ok(check(), 'Timed out waiting for the scripted transport')
}

function fixture(t, startup = '') {
  const repo = temporaryRepository(t)
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-default-')))
  const original = process.env
  const binary = join(root, 'fake.cjs')
  writeFileSync(binary, stub, { mode: 0o700 })
  const [a, b, other] = ['a', 'b', 'other'].map((label) => {
    const home = join(root, label)
    mkdirSync(home)
    writeFileSync(join(home, 'label'), label)
    writeFileSync(join(home, 'calls'), '')
    return home
  })
  let db, client, entries
  async function disconnect() {
    if (!client) return
    const exits = entries.filter((e) => e.client.proc).map((e) => once(e.client.proc, 'exit'))
    client.close()
    await Promise.all(exits)
    client = undefined
  }
  t.after(async () => {
    await disconnect()
    db?.close()
    process.env = original
    rmSync(root, { recursive: true, force: true })
  })
  async function boot(home, extra, name = 'Studio') {
    await disconnect()
    db?.close()
    process.env = { HOME: root, PATH: original.PATH, CODEX_BIN: binary, FIXTURE_BOOT: startup }
    if (home) process.env.CODEX_HOME = home
    if (extra) process.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name, home: extra }])
    const accounts = configuredAccounts()
    entries = [
      { id: 'default', name: 'Default', client: extra ? new Codex({ pinDefault: true }) : new Codex() },
      ...accounts.map(({ id, name, home }) => ({ id, name, client: new Codex({ home }) })),
    ]
    client = extra ? new CodexPool(entries) : entries[0].client
    db = new Store(join(root, 'workspace.sqlite'))
    if (!db.load().length) db.save(makeProject('Team', repo, 'main'))
    const c = new Coordinator(db, client)
    const [p] = c.projects
    if (startup !== 'manual') await client.connect()
    const act = (type, args) => c.action({ type, project: p.id, key: id(), ...args })
    const worker = async (name, accountId = 'default') => {
      const key = await act('worker', { name, role: 'Developer', accountId })
      return p.workers.find((w) => w.id === key)
    }
    const status = () => {
      const s = c.snapshot()
      return s.accounts?.find((row) => row.id === 'default') ?? s
    }
    return { c, p, act, worker, status, named: accounts[0]?.id }
  }
  return { a, b, other, boot, disconnect }
}

function held(status, home) {
  const account = status()
  assert.equal(account.accountChanged, true)
  assert.equal(account.defaultHomeChanged, true)
  assert.ok(typeof account.loginReview === 'string' && account.loginReview)
  assert.deepEqual(calls(home), [])
  return account.loginReview
}

test('changing Default never rebinds queued notes, excerpts, team updates or reports to a new home', async (t) => {
  const { a, b, boot, disconnect } = fixture(t)
  const { c, p, worker, act } = await boot(a)
  const author = await worker('Author')
  const direct = await worker('Direct')
  const excerpt = await worker('Excerpt')
  const reviewer = await worker('Reviewer')
  const recipients = [await worker('One'), await worker('Two')]
  await act('completionRule', {
    from: author.id,
    to: reviewer.id,
    endpoints: completionEndpoints(author, reviewer),
    defer: false,
    note: 'FIXTURE_RULE',
    includeResult: true,
    expectedRule: null,
  })
  await act('task', { worker: author.id, title: 'Build' })
  await until(() => author.run?.turn)
  await act('pause', { paused: true, expectedRevision: 0 })
  const text = 'FIXTURE_EXCERPT'
  const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text: text + ' FIXTURE_REPORT' }
  const turnId = author.run.turn
  c.route({ method: 'item/completed', params: { threadId: author.codex, turnId, item } })
  await c.finish(p, author, { id: turnId, status: 'completed', items: [item] })
  const reply = author.chat.find((row) => row.completedReply)
  const message = { kind: 'message', exactAddress: true, from: author.id }
  await act('message', { ...message, to: direct.id, text: 'FIXTURE_DIRECT' })
  await act('message', {
    ...message,
    to: excerpt.id,
    text,
    expectedReply: {
      sender: replyAddress(p, author),
      recipient: replyAddress(p, excerpt),
      at: reply.at,
      source: {
        project: p.id,
        worker: author.id,
        item: reply.id,
        start: 0,
        end: text.length,
        digest: createHash('sha256').update(JSON.stringify(reply.text)).digest('hex'),
      },
    },
  })
  await act('sendUpdate', {
    recipients: recipients.map(({ id, name, role }) => ({ id, name, role })),
    text: 'FIXTURE_TEAM',
  })
  for (const w of recipients) await act('task', { worker: w.id, title: 'Test' })
  await disconnect()
  await act('pause', { paused: false, expectedRevision: 1 })
  assert.equal(p.messages.length, 5)
  assert.ok(p.messages.every((m) => m.state === 'sent'))
  assert.ok(p.workers.every((w) => w === author || !w.codex))
  const queued = c.store.load()[0].messages

  // A is still reachable as a named profile. Neither the new Default nor
  // that other route may inherit this work automatically.
  const replacement = await boot(b, a)
  await replacement.act('reconnect')
  held(replacement.status, b)
  assert.equal(turns(a).length, 1)
  assert.deepEqual(replacement.p.messages, queued)

  const alias = join(a, '..', 'alias')
  symlinkSync(a, alias, 'dir')
  const restored = await boot(alias)
  assert.ok(!restored.status().accountChanged && !restored.status().loginReview)
  await until(() => restored.p.messages.every((m) => m.state === 'received'))
  const received = turns(a).slice(1)
  assert.equal(received.length, 5)
  for (const [w, tags] of [
    [direct, ['FIXTURE_DIRECT']],
    [excerpt, ['FIXTURE_EXCERPT']],
    [reviewer, ['FIXTURE_RULE', 'FIXTURE_EXCERPT', 'FIXTURE_REPORT']],
    ...recipients.map((w) => [w, ['FIXTURE_TEAM']]),
  ]) {
    const thread = restored.p.workers.find((row) => row.id === w.id).codex
    assert.deepEqual(received.find((call) => call.thread === thread)?.tags, tags)
  }
  assert.deepEqual(calls(b), [])
})

test('a single changed Default requires the current review even when a native thread would resume', async (t) => {
  const { a, b, boot, disconnect } = fixture(t)
  const currentHome = join(a, '..', 'current')
  symlinkSync(a, currentHome, 'dir')
  const { c, p, act, worker } = await boot(currentHome)
  const w = await worker('Bound')
  await act('task', { worker: w.id, title: 'Initialize' })
  await until(() => w.run?.turn)
  await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  await disconnect()
  await act('message', { kind: 'message', to: w.id, text: 'FIXTURE_DIRECT', exactAddress: true })
  // The setting is identical across restart, but now resolves to B.
  unlinkSync(currentHome)
  symlinkSync(b, currentHome, 'dir')
  const previous = held((await boot(currentHome)).status, b)
  const replacement = await boot(b)
  const current = held(replacement.status, b)
  const confirm = (expectedLoginReview) =>
    replacement.act('confirmLogin', { accountId: 'default', expectedLoginReview })
  await assert.rejects(confirm(previous), /review/)
  await replacement.act('reconnect')
  held(replacement.status, b)
  await confirm(current)
  await until(() => replacement.p.messages[0].state === 'received')
  assert.ok(!replacement.status().defaultHomeChanged && !replacement.status().loginReview)
  assert.deepEqual(turns(b), [{ method: 'turn/start', thread: w.codex, tags: ['FIXTURE_DIRECT'] }])
  const approved = await boot(currentHome)
  assert.ok(approved.status().signedIn && !approved.status().accountChanged)
  assert.equal(turns(b).length, 1)
})

test('renaming an extra profile preserves its own queue while the new Default stays held', async (t) => {
  const { a, b, other, boot, disconnect } = fixture(t)
  const { worker, act, named } = await boot(a, other)
  const fixed = await worker('Fixed', named)
  const original = await worker('Original')
  await disconnect()
  for (const w of [fixed, original])
    await act('message', {
      kind: 'message',
      to: w.id,
      text: 'FIXTURE_' + w.name.toUpperCase(),
      exactAddress: true,
    })
  const moved = await boot(b, other, 'Renamed')
  const receipt = (w) => moved.p.messages.find((m) => m.to === w.id)
  await until(() => receipt(fixed).state === 'received')
  held(moved.status, b)
  assert.equal(receipt(original).state, 'sent')
  assert.deepEqual(
    turns(other).map(({ tags }) => tags),
    [['FIXTURE_FIXED']],
  )
})

test('a missing or inaccessible Default cannot create a replacement during review', async (t) => {
  const { a, boot } = fixture(t)
  await boot(a)
  // The first path is absent, and the second is a file where a directory was expected.
  for (const path of [join(a, '..', 'missing'), join(a, 'label')]) {
    const moved = await boot(path)
    const profile = moved.status()
    assert.equal(profile.defaultHomeChanged, true)
    assert.equal(profile.online, false)
    await assert.rejects(
      moved.act('confirmLogin', { accountId: 'default', expectedLoginReview: profile.loginReview }),
      /Restore the original Default Codex home/,
    )
    assert.equal(moved.status().loginReview, profile.loginReview)
  }
  const restored = await boot(a)
  assert.equal(restored.status().online, true)
  assert.equal(restored.status().defaultHomeChanged, undefined)
})

test('a replaced live Default cannot receive a report by steering the existing turn', async (t) => {
  const { a, b, other, boot } = fixture(t)
  const { act, c, p, worker } = await boot(a, other)
  const author = await worker('Builder')
  const reviewer = await worker('Reviewer')
  await act('completionRule', {
    from: author.id,
    to: reviewer.id,
    endpoints: completionEndpoints(author, reviewer),
    defer: false,
    note: 'FIXTURE_RULE',
    includeResult: true,
    expectedRule: null,
  })
  for (const w of [author, reviewer]) await act('task', { worker: w.id, title: w.name })
  await until(() => author.run?.turn && reviewer.run?.turn)
  renameSync(a, a + '-old')
  symlinkSync(b, a, 'dir')
  const turnId = author.run.turn
  const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text: 'FIXTURE_REPORT' }
  c.route({ method: 'item/completed', params: { threadId: author.codex, turnId, item } })
  await c.finish(p, author, { id: turnId, status: 'completed', items: [item] })
  await until(() => p.messages[0]?.failed)
  const [message] = p.messages
  assert.equal(message.state, 'sent')
  assert.equal(message.to, reviewer.id)
  assert.match(message.text, /FIXTURE_REPORT/)
  assert.match(p.issues.find((i) => i.message === message.id)?.reason, /home changed/)
  assert.deepEqual(calls(b), [])
})

test('a folder replaced during login confirmation preserves the original binding and the queue', async (t) => {
  const { a, b, other, boot, disconnect } = fixture(t)
  const first = await boot(a)
  const reviewer = await first.worker('Reviewer')
  await disconnect()
  await first.act('message', { kind: 'message', exactAddress: true, to: reviewer.id, text: 'FIXTURE_DIRECT' })
  const queued = first.c.store.load()[0].messages
  const moved = await boot(b)
  const expectedLoginReview = held(moved.status, b)
  writeFileSync(join(b, 'swap-model-list'), other)
  await assert.rejects(
    moved.act('confirmLogin', { accountId: 'default', expectedLoginReview }),
    /Could not verify/,
  )
  assert.equal(realpathSync(b), other)
  assert.equal(moved.status().loginReview, expectedLoginReview)
  assert.equal(moved.status().defaultHomeChanged, true)
  assert.equal(moved.status().online, false)
  assert.deepEqual(moved.p.messages, queued)
  assert.deepEqual(calls(other), [])
  const restored = await boot(a)
  await until(() => restored.p.messages[0].state === 'received')
  assert.deepEqual(
    turns(a).map(({ tags }) => tags),
    [['FIXTURE_DIRECT']],
  )
})

for (const step of ['account-read', 'model-list']) {
  test('reconnecting cannot publish a stale account after a folder swap during ' + step, async (t) => {
    const { a, b, boot } = fixture(t)
    const { act, status } = await boot(a)
    writeFileSync(join(a, 'swap-' + step), b)
    await assert.rejects(act('reconnect'), /Could not check the Codex account|home changed/)
    assert.equal(realpathSync(a), b)
    assert.equal(status().online, false)
    assert.equal(status().signedIn, false)
    assert.deepEqual(calls(b), [])
  })
}

for (const missing of [false, true]) {
  test(
    'a Default symlink is pinned before launch' + (missing ? ' after a failed first start' : ''),
    async (t) => {
      const { a, b, boot } = fixture(t, 'manual')
      const link = a + '-alias'
      if (!missing) symlinkSync(a, link, 'dir')
      const { act, p, worker } = await boot(link)
      if (missing) {
        await assert.rejects(act('reconnect'), /disconnected/)
        symlinkSync(a, link, 'dir')
      }
      await act('reconnect')
      const reviewer = await worker('Reviewer')
      unlinkSync(link)
      symlinkSync(b, link, 'dir')
      await act('reconnect')
      await act('message', { kind: 'message', exactAddress: true, to: reviewer.id, text: 'FIXTURE_DIRECT' })
      await until(() => p.messages[0].state === 'received')
      assert.deepEqual(
        turns(a).map(({ tags }) => tags),
        [['FIXTURE_DIRECT']],
      )
      assert.deepEqual(calls(b), [])
    },
  )
}

test('a folder created by the CLI remains guarded through a symlinked parent', async (t) => {
  const { a, b, other, boot } = fixture(t, 'create')
  const parent = a + '-alias'
  symlinkSync(a, parent, 'dir')
  symlinkSync(other, join(b, 'new'), 'dir')
  const { act, p, worker } = await boot(join(parent, 'new'))
  const reviewer = await worker('Reviewer')
  await act('reconnect')
  unlinkSync(parent)
  symlinkSync(b, parent, 'dir')
  await act('message', { kind: 'message', exactAddress: true, to: reviewer.id, text: 'FIXTURE_DIRECT' })
  await until(() => p.messages[0].failed)
  assert.equal(p.messages[0].state, 'sent')
  assert.deepEqual(calls(other), [])
  const restored = await boot(join(a, 'new'))
  assert.equal(restored.status().signedIn, true)
  assert.equal(restored.status().defaultHomeChanged, undefined)
})

test('native sign-in after starting without a home binds the first accessible ~/.codex', async (t) => {
  const { a, b, boot } = fixture(t, 'signed-out')
  const { act, status, c } = await boot()
  assert.equal(status().online, true)
  assert.equal(status().signedIn, false)
  assert.equal(c.store.defaultHome(), undefined)
  const home = join(a, '..', '.codex')
  symlinkSync(a, home, 'dir')
  await act('reconnect')
  assert.equal(status().signedIn, true)
  assert.ok(c.store.defaultHome())
  unlinkSync(home)
  symlinkSync(b, home, 'dir')
  await assert.rejects(act('reconnect'), /check the Codex account/)
  held((await boot()).status, b)
})

test('late sign-in cannot release the queue until the first home is saved', async (t) => {
  const { a, boot } = fixture(t, 'signed-out')
  const { act, status, c, p } = await boot()
  const to = await act('worker', { name: 'Reviewer', role: 'Developer' })
  await act('message', { kind: 'message', exactAddress: true, to, text: 'FIXTURE_DIRECT' })
  symlinkSync(a, join(a, '..', '.codex'), 'dir')
  c.store.db.exec(
    "CREATE TRIGGER full BEFORE INSERT ON codex_default_home BEGIN SELECT RAISE(ABORT,'private'); END",
  )
  await assert.rejects(act('reconnect'), /Check storage/)
  assert.equal(status().online, false)
  assert.equal(c.store.defaultHome(), undefined)
  assert.equal(p.messages[0].state, 'sent')
  assert.deepEqual(turns(a), [])
  c.store.db.exec('DROP TRIGGER full')
  await act('reconnect')
  await until(() => p.messages[0].state === 'received')
  assert.ok(c.store.defaultHome())
  assert.equal(turns(a).length, 1)
})

test('a stale pipe cannot write names or input answers and still permits Stop', async (t) => {
  const { a, b, boot } = fixture(t)
  const { c, status } = await boot(a)
  const threadId = id()
  const name = { threadId, name: 'FIXTURE_TITLE' }
  const input = { answers: { name: { answers: ['FIXTURE_ANSWER'] } } }
  await c.client.rpc('thread/name/set', name)
  c.client.answer(id(), input)
  await c.onRequest({ id: id(), method: 'mcpServer/elicitation/request', params: {} })
  await c.onRequest({ id: id(), method: 'unavailable', params: {} })
  await until(() => calls(a).filter((r) => r.method === 'response').length === 3)
  const [title, answer, decline, rejection] = calls(a).slice(-4)
  assert.deepEqual(title.tags, ['FIXTURE_TITLE'])
  assert.deepEqual(answer.tags, ['FIXTURE_ANSWER'])
  assert.equal(decline.declined, true)
  assert.equal(rejection.code, -32601)
  renameSync(a, a + '-old')
  symlinkSync(b, a, 'dir')
  await assert.rejects(c.client.rpc('thread/name/set', name), /home changed/)
  await assert.rejects(c.client.history(threadId), /home changed/)
  await c.client.rpc('turn/interrupt', { threadId, turnId: id() })
  assert.throws(() => c.client.answer(id(), input), { code: 'CODEX_HOME_CHANGED' })
  assert.equal(status().online, false)
  assert.deepEqual(calls(b), [{ method: 'turn/interrupt', thread: threadId, tags: [] }])
})

test('a changed folder expires an incoming tool request before it can create work or receive context', async (t) => {
  const { a, b, boot } = fixture(t)
  const { c, status } = await boot(a)
  let requests = 0
  c.client.on('request', () => requests++)
  writeFileSync(join(a, 'swap-fixture-request'), b)
  await c.client.rpc('fixture/request', {
    id: id(),
    method: 'item/tool/call',
    params: { tool: 'relay_team' },
  })
  await until(() => !status().online)
  assert.equal(requests, 0)
  assert.deepEqual(calls(b), [])
})

test('an automatic decline retires a stale pipe but still surfaces ordinary response failures', async (t) => {
  const { a, b, boot } = fixture(t)
  const { c, status } = await boot(a)
  const decline = () => c.onRequest({ id: id(), method: 'mcpServer/elicitation/request', params: {} })
  const answer = c.client.answer
  c.client.answer = () => {
    throw new Error('ordinary failure')
  }
  await assert.rejects(decline(), /ordinary failure/)
  c.client.answer = answer
  renameSync(a, a + '-old')
  symlinkSync(b, a, 'dir')
  await decline()
  assert.equal(status().online, false)
  assert.deepEqual(calls(b), [])
})
