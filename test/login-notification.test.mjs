import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// Real stdio ordering, including a notice from inside account/read itself.
const cli = `#!/usr/bin/env node
let signedIn=true, reads=0, binds=0, starts=0, hold=false, pending, echo=false
const fs=require('node:fs')
const trace=process.env.CODEX_HOME+'/trace'
let email=fs.existsSync(trace)?'original@example.invalid':undefined
const approval=id=>send({id,method:'item/commandExecution/requestApproval',params:{threadId:'same-id',turnId:'turn',itemId:String(id),command:'fixture '+id}})
const send = packet=>console.log(JSON.stringify(packet))
const notify = ()=>send({method:'account/updated',params:{authMode:signedIn?'chatgpt':null,planType:null}})
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line)
  if(id==null)return
  if(email)fs.appendFileSync(trace,(method||'answer '+id)+'\\n')
  if(!method)return
  let result={}
  switch(method){
    case 'account/read':
      reads++
      result={account:signedIn?{type:'chatgpt',email}:null,requiresOpenaiAuth:true}
      if(hold){hold=false;pending={id,result};return}
      if(echo==='error')return send({id,error:{message:'private-error@example.invalid'}})
      if(echo==='later')setTimeout(notify,20)
      else if(echo)notify()
      break
    case 'config/read':result={config:{}};break
    case 'model/list':
      result={data:[{model:'fixture',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}
      break
    case 'fixture/approval':approval(701);break
    case 'fixture/change':
      if(params.email)email=params.email
      signedIn=params.signedIn
      echo=params.echo
      for(let i=0;i<(params.count||1);i++)notify()
      if(params.email)approval(702)
      break
    case 'fixture/hold':hold=true;break
    case 'fixture/release':send(pending);pending=null;break
    case 'fixture/stats':result={reads,binds,starts};break
    case 'thread/start':binds++;result={thread:{id:binds===1?'same-id':'next-id',status:{type:'idle'}}};break
    case 'turn/start':starts++;result={turn:{id:starts===1?'turn':'next-turn',status:'inProgress'}};break
  }
  send({id,result})
})
`

async function fixture(t, pooled = false, known = false) {
  const cwd = temporaryRepository(t)
  const bin = join(cwd, '.git', 'fake.cjs')
  writeFileSync(bin, cli, { mode: 0o700 })
  const home = mkdtempSync(join(cwd, '.git', 'studio-'))
  const trace = join(home, 'trace')
  if (known) writeFileSync(trace, '')
  const studio = new Codex({ home })
  const primary = pooled ? new Codex({ home: mkdtempSync(join(cwd, '.git', 'home-')) }) : undefined
  const client = pooled
    ? new CodexPool([
        { id: 'default', name: 'Default', client: primary },
        { id: 'studio', name: 'Studio', client: studio },
      ])
    : studio
  const db = new Store(':memory:')
  t.after(async () => {
    const exited = [studio, primary].filter((c) => c?.proc).map((c) => once(c.proc, 'exit'))
    client.close()
    await Promise.all(exited)
    db.close()
  })
  const old = process.env.CODEX_BIN
  process.env.CODEX_BIN = bin
  try {
    await client.connect()
  } finally {
    if (old === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = old
  }
  const p = makeProject('Probe', cwd, 'main')
  p.effortPolicy = 'medium'
  p.workerModel = 'fixture'
  db.save(p)
  const changed = t.mock.fn()
  const c = new Coordinator(db, client, changed, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  return { c, client, studio, act, changed, trace: () => readFileSync(trace, 'utf8').trim().split('\n') }
}
const stats = (client) => client.rpc('fixture/stats', {})

test('a sign-out burst without a reported email withdraws only one profile and verified restoration starts its queued work once', async (t) => {
  const { c, client, studio, act, changed } = await fixture(t, true)
  const proc = studio.proc
  const owners = []
  for (const accountId of ['default', 'studio']) {
    const worker = await act('worker', { name: accountId, accountId, role: 'Review' })
    owners.push(worker)
    await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
    await act('task', { worker, title: 'Check ' + accountId })
  }
  changed.mock.resetCalls()
  const events = []
  client.on('accountChanged', (verified) => events.push(verified))
  await studio.rpc('fixture/change', { signedIn: false, count: 30 })
  assert.deepEqual(events, [false])
  assert.ok(changed.mock.callCount())
  const state = c.snapshot()
  assert.deepEqual(
    state.accounts.map((a) => [a.online, a.signedIn, a.models.length, a.defaultModel]),
    [
      [true, true, 1, 'fixture'],
      [true, false, 0, undefined],
    ],
  )
  assert.doesNotMatch(JSON.stringify(state), /demo@example/)
  for (const worker of owners.reverse())
    await act('pauseWorker', { worker, paused: false, expectedRevision: 1 })
  const [project] = c.projects
  await t.waitFor(async () => {
    assert.ok(project.workers[0].run?.turn)
    assert.deepEqual(await stats(studio), { reads: 2, binds: 0, starts: 0 })
  })
  assert.deepEqual(
    project.tasks.map((task) => task.status),
    ['working', 'queued'],
  )
  assert.deepEqual(
    c.snapshot().projects[0].usage.workers.map((w) => w.turns),
    [1, 0],
  )

  await studio.rpc('fixture/hold', {})
  await studio.rpc('fixture/change', { signedIn: true })
  await t.waitFor(async () => assert.deepEqual(await stats(studio), { reads: 3, binds: 0, starts: 0 }))
  assert.equal(c.snapshot().accounts[1].signedIn, false)
  await studio.rpc('fixture/release', {})
  await t.waitFor(() => assert.ok(project.workers[1].run?.turn))
  assert.deepEqual(events, [false, false, true])
  assert.equal(studio.proc, proc)
  assert.deepEqual(await stats(client.forAccount('default')), { reads: 1, binds: 1, starts: 1 })
  assert.deepEqual(await stats(studio), { reads: 3, binds: 1, starts: 1 })
  assert.deepEqual(
    c.snapshot().projects[0].usage.workers.map((w) => w.turns),
    [1, 1],
  )
})

test('single client retires a stale identity read and does not recursively refresh on CLI echoes', async (t) => {
  const { studio, c, act } = await fixture(t)
  await studio.rpc('fixture/hold', {})
  const stale = studio.refreshAccount()
  await studio.rpc('fixture/change', { signedIn: false })
  await studio.rpc('fixture/release', {})
  await stale
  assert.equal(c.snapshot().signedIn, false)
  await t.waitFor(async () => assert.equal((await stats(studio)).reads, 3))
  await studio.rpc('fixture/change', { signedIn: true, echo: true })
  await t.waitFor(async () => assert.equal((await stats(studio)).reads, 4))
  await delay(250)
  assert.equal((await stats(studio)).reads, 4)
  assert.equal(c.snapshot().signedIn, false)
  assert.deepEqual(studio.models, [])
  await studio.rpc('fixture/change', { signedIn: true })
  await act('reconnect')
  assert.equal(c.snapshot().signedIn, true)
  await delay(150)
  assert.equal((await stats(studio)).reads, 5)
})

test('delayed CLI echoes stop automatically without blocking explicit verification', async (t) => {
  const { studio, c, act } = await fixture(t)
  await studio.rpc('fixture/change', { signedIn: false, echo: 'later' })
  await t.waitFor(async () => assert.equal((await stats(studio)).reads, 3))
  await delay(300)
  assert.equal((await stats(studio)).reads, 3)
  assert.equal(c.snapshot().signedIn, false)
  await studio.rpc('fixture/change', { signedIn: true })
  await act('reconnect')
  assert.ok(c.snapshot().signedIn)
})
test('a rejected notification refresh does not expose errors or tear down an existing turn', async (t) => {
  const { studio, c, act } = await fixture(t)
  const worker = await act('worker', { name: 'QA', role: 'Review' })
  await act('task', { worker, title: 'Check' })
  const [project] = c.projects
  await t.waitFor(() => assert.ok(project.workers[0].run?.turn))
  await studio.rpc('fixture/change', { signedIn: true, echo: 'error' })
  await t.waitFor(async () => assert.equal((await stats(studio)).reads, 2))
  const state = c.snapshot()
  assert.equal(state.online, true)
  assert.equal(state.signedIn, false)
  assert.doesNotMatch(JSON.stringify(state), /private-error/)
  assert.equal(project.workers[0].run.turn, 'turn')
  await studio.rpc('fixture/change', { signedIn: true })
  await t.waitFor(() => assert.ok(c.snapshot().signedIn))
  assert.deepEqual(await stats(studio), { reads: 3, binds: 1, starts: 1 })
})

for (const same of [false, true]) {
  test(`connected known login notice with ${same ? 'same' : 'different'} email gates queued work and approvals`, async (t) => {
    const { c, client, studio, act, trace } = await fixture(t, true, true)
    const [p] = c.projects
    const add = (name, accountId = 'studio') => act('worker', { name, accountId, role: 'Review' })
    const first = await add('First')
    const queued = await add('Queued')
    const other = await add('Other', 'default')
    await act('task', { worker: first, title: 'Await approval' })
    await t.waitFor(() => assert.ok(p.workers[0].run?.turn))
    await studio.rpc('fixture/approval', {})
    const permissions = () => p.issues.filter((i) => i.kind === 'permission')
    const [original] = permissions()
    const approve = () => act('resolve', { id: original.id, answer: 'Allow once' })
    await act('pauseWorker', { worker: queued, paused: true, expectedRevision: 0 })
    await act('task', { worker: queued, title: 'Queued work' })
    const privacy = () =>
      assert.doesNotMatch(
        JSON.stringify(c.snapshot()),
        /@example\.invalid|"email"|planType|authMode|requiresOpenaiAuth/,
      )
    privacy()

    // Stretch the verification window without depending on wall-clock scheduling.
    const gate = Promise.withResolvers()
    const rpc = studio.rpc.bind(studio)
    t.mock.method(studio, 'rpc', async (method, params) => {
      const value = await rpc(method, params)
      if (method === 'account/read') await gate.promise
      return value
    })
    await studio.rpc('fixture/change', {
      signedIn: true,
      count: 20,
      email: same ? 'original@example.invalid' : 'other@example.invalid',
    })
    assert.equal(c.snapshot().accounts[1].signedIn, false)
    await assert.rejects(approve(), /account check/)
    await act('pauseWorker', { worker: queued, paused: false, expectedRevision: 1 })
    await act('task', { worker: other, title: 'Independent' })
    await t.waitFor(() => assert.ok(p.workers[2].run?.turn))
    await t.waitFor(() => assert.equal(trace().filter((x) => x === 'account/read').length, 2))
    assert.equal(p.tasks[1].status, 'queued')
    assert.equal(permissions().length, 1)
    assert.ok(!original.closed)
    const calls = () => trace().filter((x) => /^(thread\/start|turn\/start|answer )/.test(x))
    const initial = ['thread/start', 'turn/start']
    assert.deepEqual(calls(), initial)
    privacy()
    gate.resolve()
    if (same) {
      await t.waitFor(() => assert.ok(p.workers[1].run?.turn))
      assert.equal(permissions().length, 2)
      assert.deepEqual(calls(), [...initial, ...initial])
      await approve()
      await stats(studio)
      assert.deepEqual(calls(), [...initial, ...initial, 'answer 701'])
    } else {
      await t.waitFor(() => assert.equal(c.snapshot().accounts[1].accountChanged, true))
      assert.equal(p.tasks[0].status, 'interrupted')
      assert.equal(p.tasks[1].status, 'queued')
      assert.equal(permissions().length, 1)
      assert.equal(original.closed, 'Expired')
      await assert.rejects(approve(), /already resolved/)
      assert.deepEqual(calls(), initial)
    }
    assert.equal(trace().filter((x) => x === 'account/read').length, 2)
    assert.deepEqual(await stats(client.forAccount('default')), { reads: 1, binds: 1, starts: 1 })
    privacy()
  })
}
