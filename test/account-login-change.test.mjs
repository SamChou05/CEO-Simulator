import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { configuredAccounts } from '../server/accounts/config.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { actionStarted } from '../server/action-observations.mjs'
import { resumeOutcomes } from '../server/move-outcomes.mjs'
import { Store, id, makeProject } from '../server/store.mjs'
import { captureTeam } from '../src/teams/presets.mjs'
import { exportPreset } from '../src/teams/transfer.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

// The fake CLI accepts any thread ID, even after a login change. Relay must guard the send.
const stub = `#!/usr/bin/env node
const fs = require('node:fs')
const {randomUUID}=require('node:crypto')
const home = process.env.CODEX_HOME
let login
require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
 const {id,method,params}=JSON.parse(line)
 if(id==null)return
 let result={}
 if(method==='account/read'){
   login=fs.readFileSync(home+'/login','utf8')
   result={account:{type:'chatgpt',email:login+'@synthetic.invalid',planType:'plus'},requiresOpenaiAuth:true}
 }
 if(method==='config/read')result={config:{}}
 if(method==='model/list')result={data:[{model:'test',displayName:'Test',isDefault:true,supportedReasoningEfforts:[{reasoningEffort:'medium'}]}]}
 if(method==='thread/start'||method==='thread/resume') result={thread:{id:params.threadId||randomUUID(),cwd:params.cwd,status:{type:'idle'}}}
 if(method==='turn/start')result={turn:{id:randomUUID(),status:'inProgress'}}
 fs.appendFileSync(home+'/trace',JSON.stringify({login,method,thread:params?.threadId,goal:params?.input?.at(-1)?.text})+'\\n')
 console.log(JSON.stringify({id,result}))
})
`
async function waitFor(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return
    await delay(10)
  }
  assert.fail('No expected start')
}
async function exercise(t, changed) {
  const root = mkdtempSync(join(tmpdir(), 'relay-login-'))
  const previous = process.env.CODEX_BIN
  const db = new Store(':memory:')
  const clients = []
  let pool
  t.after(async () => {
    const exits = clients.filter((c) => c.proc).map((c) => once(c.proc, 'exit'))
    pool?.close()
    await Promise.all(exits)
    db.close()
    if (previous === undefined) delete process.env.CODEX_BIN
    else process.env.CODEX_BIN = previous
    rmSync(root, { recursive: true, force: true })
  })
  process.env.CODEX_BIN = join(root, 'fake.cjs')
  writeFileSync(process.env.CODEX_BIN, stub, { mode: 0o700 })
  const homes = ['control', 'original'].map((name) => {
    const home = join(root, name)
    mkdirSync(home)
    writeFileSync(join(home, 'login'), name)
    return home
  })
  const config = {
    CODEX_HOME: homes[0],
    RELAY_CODEX_ACCOUNTS: JSON.stringify([{ name: 'Work', home: homes[1] }]),
  }
  const [{ id: accountId }] = configuredAccounts(config)
  clients.push(...homes.map((home) => new Codex({ home })))
  pool = new CodexPool([
    { id: 'default', name: 'Default', client: clients[0] },
    { id: accountId, name: 'Work', client: clients[1] },
  ])
  const seed = makeProject('Team', temporaryRepository(t), 'main')
  db.save(seed)
  const exposed = []
  const events = []
  for (const name of ['ready', 'offline', 'event', 'request'])
    pool.on(name, (...args) => events.push([name, ...args]))
  let c
  c = new Coordinator(
    db,
    pool,
    () => {
      if (c) exposed.push(JSON.stringify(c.snapshot()))
    },
    { observeCheckout: () => ({ branch: 'main', dirty: false, revision: 'a'.repeat(40) }) },
  )
  const [p] = c.projects
  const act = (type, args) => c.action({ type, key: id(), project: p.id, ...args })
  const snap = () => c.snapshot().projects[0]
  const worker = (id) => p.workers.find((w) => w.id === id)
  const status = (id) => p.tasks.find((t) => t.id === id).status
  const trace = (i) =>
    readFileSync(join(homes[i], 'trace'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
  const starts = (i) => trace(i).filter((x) => x.method === 'turn/start')
  await act('reconnect')
  const reconnect = async (login) => {
    writeFileSync(join(homes[1], 'login'), login)
    await act('reconnect')
    assert.equal(configuredAccounts(config)[0].id, accountId)
    assert.equal(
      trace(1)
        .filter((x) => x.method === 'account/read')
        .at(-1).login,
      login,
    )
  }
  async function checkPrivacy() {
    const team = exportPreset({ id: id(), kind: 'team', name: 'Export', members: captureTeam(snap()) })
    const history = await act('history')
    assert.ok(history.length)
    assert.doesNotMatch(
      JSON.stringify([events, exposed, c.snapshot(), history, db.load(), team]),
      /@synthetic\.invalid|planType|requiresOpenaiAuth|"email"|\\\"email\\\"/,
    )
  }
  const interruptedWorker = await act('worker', { name: 'First', role: 'Developer', accountId })
  const queuedWorker = await act('worker', { name: 'Second', role: 'Developer', accountId })
  const independent = await act('worker', { name: 'Other', role: 'Developer' })
  const version = (id) => snap().workers.find((w) => w.id === id).missionVersion
  const submit = (worker, title) => act('task', { worker, title, expectedTaskOwner: version(worker) })
  const task = await submit(interruptedWorker, 'Interrupted work')
  await waitFor(() => worker(interruptedWorker).run?.turn)
  const w = worker(interruptedWorker)
  actionStarted(c, p, w, { id: id() }, w.run.turn, 'command', 'Running command', 'Synthetic operation')
  await act('pauseWorker', { worker: queuedWorker, paused: true, expectedRevision: 0 })
  const queued = await submit(queuedWorker, 'Queued work')
  assert.equal(status(queued), 'queued')
  const offline = once(clients[1], 'offline')
  clients[1].close()
  await offline
  assert.equal(status(task), 'interrupted')
  const row = snap().tasks.find((t) => t.id === task)
  const review = resumeOutcomes(snap(), row)
  assert.equal(review.rows.length, 1)
  const payload = {
    id: task,
    expectedAssignmentVersion: row.assignmentVersion,
    expectedAttemptId: row.attempts.at(-1).id,
    reviewedOutcomes: review.review,
  }
  await act('pauseWorker', { worker: queuedWorker, paused: false, expectedRevision: 1 })
  assert.equal(status(queued), 'queued')

  const interruption = snap().issues.find((i) => i.task === task && !i.closed)
  assert.ok(interruption)
  await reconnect(changed ? 'replacement' : 'original')
  // A hold on Work must not prevent another account from starting.
  await submit(independent, 'Independent work')
  await waitFor(() => worker(independent).run?.turn)
  assert.equal(starts(0)[0].login, 'control')
  if (changed) {
    const intact = () => {
      for (const state of [snap(), db.load()[0]]) {
        assert.equal(state.tasks.find((t) => t.id === queued).status, 'queued')
        assert.equal(state.tasks.find((t) => t.id === task).status, 'interrupted')
        assert.ok(state.issues.some((i) => i.id === interruption.id && !i.closed))
      }
    }
    intact()
    await assert.rejects(act('resume', payload), /account|profile|login|identity|sign.in/i)
    intact()
    await checkPrivacy()
    await reconnect('original')
  }
  await waitFor(() => worker(queuedWorker).run?.turn)
  assert.equal(status(task), 'interrupted')
  assert.ok(snap().issues.some((i) => i.id === interruption.id && !i.closed))
  if (!changed) {
    await act('resume', payload)
    await waitFor(() => worker(interruptedWorker).run?.turn)
    assert.equal(starts(1)[0].thread, starts(1)[2].thread)
  }
  assert.deepEqual(
    starts(1).map((x) => [x.login, x.goal]),
    [
      ['original', 'Interrupted work'],
      ['original', 'Queued work'],
      ...(changed ? [] : [['original', 'Interrupted work']]),
    ],
  )
  assert.equal(starts(0).length, 1)
  // Discovery is allowed. No conversation or other work can reach a replacement.
  assert.deepEqual(
    trace(1).filter(
      (x) => x.login === 'replacement' && !['account/read', 'config/read', 'model/list'].includes(x.method),
    ),
    [],
  )
  await checkPrivacy()
}

test('The same login reconnects, starts queued work and accepts reviewed Resume', (t) => exercise(t, false))
test('A new login in the same Codex home holds queued work and refuses reviewed Resume until restored', (t) =>
  exercise(t, true))
