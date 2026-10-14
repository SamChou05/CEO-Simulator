import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CodexPool } from '../server/accounts/pool.mjs'
import { CodexLogin } from '../server/accounts/codex-login.mjs'
import { Codex, toolResult } from '../server/codex.mjs'

// Script the real stdio transport. Files select only fixture modes. No login
// data or credentials are read from the host or written into a profile.
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'relay-login-'))
  const bin = join(root, 'fixture.cjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
const fs=require('node:fs')
const reply=(row)=>console.log(JSON.stringify(row))
let received=0,retire=false
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line)
  if(id==null)return
  if(!method){received++;return}
  let result={}
  if(method==='account/read'){
    const mode=fs.readFileSync(process.env.CODEX_HOME+'/mode','utf8')
    if(retire)reply({method:'serverRequest/resolved',params:{requestId:9}})
    retire=false
    if(mode==='error')return reply({id,error:{message:'Private login @example.invalid'}})
    if(mode==='anonymous')result={requiresOpenaiAuth:false}
    else if(mode==='out')result={account:null,requiresOpenaiAuth:true}
    else result={account:{type:'chatgpt',email:mode==='missing'?'  ':mode+'@example.invalid'}}
  }
  if(method==='config/read')result={config:{}}
  if(method==='model/list')result={data:[{model:'test',isDefault:true}]}
  if(method==='fixture/request')reply({id:7,method:'item/commandExecution/requestApproval',params:{threadId:'same',turnId:'turn'}})
  if(method==='fixture/delegate'){
    retire=params.retire
    reply({id:9,method:'item/tool/call',params:{tool:'relay_delegate'}})
  }
  if(method==='fixture/count')result=received
  reply({id,result})
})
`,
    { mode: 0o700 },
  )
  const prior = process.env.CODEX_BIN
  process.env.CODEX_BIN = bin
  const clients = []
  t.after(async () => {
    if (prior === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = prior
    await Promise.all(
      clients.map(async (client) => {
        if (!client.proc) return
        const exited = once(client.proc, 'exit')
        client.close()
        await exited
      }),
    )
    rmSync(root, { recursive: true, force: true })
  })
  return (name) => {
    const home = join(root, name)
    mkdirSync(home)
    const mode = (value) => writeFileSync(join(home, 'mode'), value)
    mode(name)
    const client = new Codex({ home })
    clients.push(client)
    return { client, mode }
  }
}

test('unknown from startup stays usable, missing or different login after a signal requires restoration', async (t) => {
  const { client, mode } = fixture(t)('anonymous')
  const events = []
  client.on('offline', (reason) => events.push(reason))
  await client.connect()
  assert.equal(client.signedIn, true)
  mode('missing')
  await client.refreshAccount()
  assert.equal(client.signedIn, true)
  assert.equal(client.accountChanged, undefined)
  mode('original')
  await client.refreshAccount()
  await client.refreshAccount()
  assert.equal(client.accountDefault, 'test')
  for (const next of ['missing', 'anonymous', 'out', 'replacement']) {
    mode(next)
    await assert.rejects(
      client.online ? client.refreshAccount() : client.connect(),
      next === 'replacement' ? /different login/ : /no longer reports/,
    )
    assert.equal(client.accountChanged, true)
    assert.equal(client.online, false)
    assert.equal(client.signedIn, false)
    assert.deepEqual(client.models, [])
    await assert.rejects(client.rpc('turn/start', {}), /offline/)
  }
  mode('original')
  await client.connect()
  assert.equal(client.accountChanged, undefined)
  assert.equal(client.signedIn, true)
  assert.equal(client.accountDefault, 'test')
  mode('error')
  await assert.rejects(client.refreshAccount(), /Could not check/)
  assert.equal(client.online, false)
  assert.doesNotMatch(JSON.stringify([events, client]), /@example|loginKey|email|digest|Private login/)
})

test('explicit refresh blocks stale approvals, invalidates one pool generation and keeps other accounts working', async (t) => {
  const create = fixture(t)
  const main = create('primary')
  const { client, mode } = create('original')
  const pool = new CodexPool([
    { id: 'default', name: 'Default', client: main.client },
    { id: 'work', name: 'Work', client },
  ])
  const work = pool.forAccount('work')
  const requests = [],
    lost = []
  pool.on('request', (packet) => requests.push(packet))
  pool.on('offline', (_, id) => lost.push(id))
  await pool.connect()
  await work.rpc('fixture/request', {})
  await pool.rpc('fixture/request', {})
  const [old, other] = requests
  assert.equal(Object.hasOwn(pool.accounts()[1], 'accountChanged'), false)
  mode('replacement')
  const refresh = pool.refreshAccount()
  assert.throws(() => pool.answer(old.id, { decision: 'accept' }), /account check/)
  assert.throws(() => pool.answer(old.id, toolResult('human answer')), /account check/)
  await assert.rejects(work.rpc('turn/start', { threadId: old.params.threadId }), /account check/)
  await refresh
  assert.deepEqual(lost, ['work'])
  assert.equal(work.accountChanged, true)
  assert.equal(work.online, false)
  assert.equal(pool.accounts()[1].accountChanged, true)
  assert.equal(pool.accounts()[0].signedIn, true)
  pool.answer(other.id, { decision: 'decline' })
  await pool.refreshAccount()
  assert.equal(work.online, false)
  mode('original')
  await pool.refreshAccount()
  assert.equal(work.accountChanged, undefined)
  assert.equal(work.signedIn, true)
  await work.rpc('fixture/request', {})
  assert.notEqual(requests[2].id, old.id)
  assert.throws(() => pool.answer(old.id, { decision: 'accept' }), /unavailable/)
  work.answer(requests[2].id, { decision: 'decline' })
  assert.doesNotMatch(JSON.stringify(pool.accounts()), /@example|email|digest|loginKey/)
})

test('a refresh preserves an automatic delegation response only for the same live request', async (t) => {
  const { client } = fixture(t)('original')
  await client.connect()
  for (const retire of [false, true]) {
    await client.rpc('fixture/delegate', { retire })
    const refreshing = client.refreshAccount()
    client.answer(9, toolResult('child'))
    await refreshing
    assert.equal(await client.rpc('fixture/count', {}), 1)
  }
})

test('late account responses cannot clear drift or repin a client after restoring the original', async (t) => {
  const { client, mode } = fixture(t)('original')
  await client.connect()
  const rpc = client.rpc.bind(client)
  const gate = Promise.withResolvers()
  client.rpc = () => gate.promise
  const late = client.refreshAccount()
  client.rpc = rpc
  mode('replacement')
  await assert.rejects(client.refreshAccount(), /different login/)
  gate.resolve({ account: { type: 'chatgpt', email: 'original@example.invalid' } })
  await late
  assert.equal(client.accountChanged, true)
  assert.equal(client.signedIn, false)
  mode('original')
  await client.connect()
  assert.equal(client.accountChanged, undefined)
})

test('a login check bounds buffered activity and discards it all on disconnect', () => {
  for (const large of [false, true]) {
    const login = new CodexLogin()
    const marker = { method: 'fixture/marker' }
    login.check({ type: 'chatgpt', email: 'fixture@example.invalid' })
    login.hold()
    const line = large ? 'é'.repeat(2 * 1024 * 1024) : JSON.stringify(marker)
    for (let i = 0; i < (large ? 1 : 2048); i++) assert.equal(login.buffer(marker, line), true)
    assert.equal(login.buffer(marker, '{}'), false)
    login.disconnect()
    login.release(assert.fail, assert.fail)
  }
})
