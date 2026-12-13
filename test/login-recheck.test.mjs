import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const cli = `#!/usr/bin/env node
const send = packet => console.log(JSON.stringify(packet))
const notice = () => send({method:'account/updated',params:{}})
const turn = {threadId:'thread',turnId:'turn'}
const note = text => send({id:17,method:'item/tool/call',params:{
  ...turn,tool:'relay_note',callId:text,arguments:{text}
}})
let reads=0, replies=0
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(id==null)return
  if(!method){replies++;return}
  let result={}
  switch(method){
    case 'account/read':
      reads++
      result={account:{type:'chatgpt',email:'same@example.invalid'}}
      if(reads===1 && require('node:fs').existsSync(__filename+'.slow')){
        notice()
        send({method:'fixture/marker',params:{}})
        // Outlast the notice debounce while the client is still connecting.
        return setTimeout(()=>send({id,result}),250)
      }
      break
    case 'config/read':result={config:{}};break
    case 'model/list':result={data:[{model:'fixture',isDefault:true}]};break
    case 'thread/start':result={thread:{id:'thread',status:{type:'idle'}}};break
    case 'turn/start':result={turn:{id:'turn',status:'inProgress'}};break
    case 'fixture/retire':
      notice()
      note('Retired finding')
      send({method:'serverRequest/resolved',params:{...turn,requestId:17}})
      note('Current finding')
      break
    case 'fixture/stats':result={reads,replies};break
  }
  send({id,result})
})
`

async function fixture(t) {
  const cwd = temporaryRepository(t)
  const bin = join(cwd, '.git', 'login.cjs')
  writeFileSync(bin, cli, { mode: 0o700 })
  const old = process.env.CODEX_BIN
  process.env.CODEX_BIN = bin
  const client = new Codex({ home: join(cwd, '.git') })
  t.after(async () => {
    if (old === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = old
    if (!client.proc) return
    const exited = once(client.proc, 'exit')
    client.close()
    await exited
  })
  await client.connect()
  return { client, cwd, bin }
}

test('a notice during slow reconnect rechecks the same login and releases held activity once', async (t) => {
  const { client, bin } = await fixture(t)
  const offline = once(client, 'offline')
  client.close()
  await offline
  writeFileSync(bin + '.slow', '')
  const events = []
  client.on('event', (packet) => events.push(packet.method))
  await client.connect()
  await t.waitFor(() => assert.equal(client.signedIn, true))
  assert.equal(client.accountDefault, 'fixture')
  assert.deepEqual(events, ['fixture/marker'])
  assert.deepEqual(await client.rpc('fixture/stats', {}), { reads: 2, replies: 0 })
})

test('login recheck skips a retired tool call and honors later reuse of its request ID', async (t) => {
  const { client, cwd } = await fixture(t)
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Probe', cwd, 'main')
  db.save(p)
  const c = new Coordinator(db, client, () => {}, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  const act = (type, fields) => c.action({ type, project: p.id, key: id(), ...fields })
  const worker = await act('worker', { name: 'Sky', role: 'Review' })
  await act('task', { worker, title: 'Check' })
  const [project] = c.projects
  await t.waitFor(() => assert.equal(project.workers[0].run?.turn, 'turn'))
  await client.rpc('fixture/retire', {})
  await t.waitFor(() => assert.equal(client.signedIn, true))
  assert.deepEqual(
    project.notes.map((note) => note.text),
    ['Current finding'],
  )
  assert.deepEqual(await client.rpc('fixture/stats', {}), { reads: 2, replies: 1 })
})
