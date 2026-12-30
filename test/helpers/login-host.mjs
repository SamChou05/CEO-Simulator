import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { relayServer } from './relay-server.mjs'

const cli = (confirmReadOnly) => `#!/usr/bin/env node
const fs = require('node:fs')
const home = process.env.CODEX_HOME
let login
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line)
  if(id==null)return
  let result={}
  if(method==='account/read'){
    login=fs.readFileSync(home+'/login','utf8')
    result={account:{type:'chatgpt',email:login+'@synthetic.invalid'},requiresOpenaiAuth:true}
  }
  if(method==='config/read')result={config:{}}
  if(method==='model/list')result={data:[]}
  if(method.startsWith('thread/')||method.startsWith('turn/'))
    fs.appendFileSync(home+'/work',login+' '+method+'\\n')
  if(method==='thread/start'||method==='thread/resume')
    result={thread:{id:params.threadId||crypto.randomUUID(),cwd:params.cwd,status:{type:'idle'}}}
  if(${confirmReadOnly}&&method==='thread/start'&&params.ephemeral&&params.sandbox==='read-only'&&params.approvalPolicy==='never'){
    result.thread.ephemeral=true
    result.sandbox={type:'readOnly',networkAccess:false}
    result.approvalPolicy='never'
  }
  if(method==='turn/start')result={turn:{id:crypto.randomUUID(),status:'inProgress'}}
  console.log(JSON.stringify({id,result}))
})
`

async function until(read) {
  for (let i = 0; i < 400; i++) {
    const value = await read()
    if (value) return value
    await wait(20)
  }
  assert.fail('Timed out waiting for Relay')
}

// Each scenario keeps its own CLI homes and SQLite database across process restarts.
export function loginHost(t, name, { confirmReadOnly = false } = {}) {
  const relay = relayServer(name, { provider: 'fake.cjs' })
  let server, url
  t.after(async () => {
    try {
      await stop()
    } finally {
      await relay.cleanup()
    }
  })
  const home = join(relay.home, 'work-profile')
  mkdirSync(home)
  writeFileSync(relay.env.CODEX_BIN, cli(confirmReadOnly), { mode: 0o700 })
  relay.env.CODEX_HOME = relay.home
  relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name: 'Work', home }])
  writeFileSync(join(relay.home, 'login'), 'independent')
  const login = (value) => writeFileSync(join(home, 'login'), value)
  login('original')
  writeFileSync(join(home, 'work'), '')
  const trace = () => readFileSync(join(home, 'work'), 'utf8')
  const independentTrace = () => readFileSync(join(relay.home, 'work'), 'utf8')

  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode) return
    const child = server
    const closed = once(child, 'close')
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000).unref()
    try {
      child.kill()
      await closed
    } finally {
      clearTimeout(timer)
    }
  }
  const state = async () => (await fetch(url + '/api/state')).json()
  // Start the real server without Vite. Only the browser scenario needs a build.
  async function boot() {
    await stop()
    const socket = createServer().listen(0, '127.0.0.1')
    await once(socket, 'listening')
    const port = socket.address().port
    await new Promise((resolve) => socket.close(resolve))
    url = 'http://127.0.0.1:' + port
    server = spawn(process.execPath, [fileURLToPath(new URL('../../server/index.mjs', import.meta.url))], {
      env: { ...relay.env, PORT: String(port) },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return until(async () => {
      assert.equal(server.exitCode, null, server.stderr.read()?.toString())
      const snapshot = await state().catch(() => null)
      if (snapshot?.accounts?.length !== 2) return
      const [primary, work] = snapshot.accounts
      if (primary.online && (work.online || work.loginReview)) return work
    })
  }
  async function call(type, data = {}) {
    const response = await fetch(url + '/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ type, key: randomUUID(), ...data }),
    })
    const body = await response.json()
    if (!response.ok) throw Error(body.error)
    return body.result
  }

  const projectState = async (id) => (await state()).projects.find((p) => p.id === id)
  const waitForTurn = (project, task) =>
    until(async () => (await projectState(project)).tasks.find((x) => x.id === task)?.attempts?.[0]?.turn)
  return {
    boot,
    call,
    login,
    trace,
    independentTrace,
    state,
    projectState,
    waitForTurn,
    db: relay.db,
    get url() {
      return url
    },
  }
}
