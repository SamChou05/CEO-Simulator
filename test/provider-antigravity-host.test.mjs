import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { id, makeProject, Store } from '../server/store.mjs'
import { configuredAntigravity } from '../server/providers/antigravity/review.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function until(fn) {
  for (let i = 0; i < 200; i++) {
    const result = await fn()
    if (result) return result
    await delay(30)
  }
  assert.fail('Timed out waiting for a scripted ACP turn.')
}

function fixture(t) {
  const s = relayServer('acp')
  t.after(() => s.cleanup())
  const home = join(s.home, 'profile')
  const folder = join(home, '.gemini', 'antigravity-cli')
  const settings = join(folder, 'settings.json')
  const executable = join(s.home, 'agy')
  const trace = join(home, 'trace')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const deny = ['command', 'read_file', 'write_file', 'read_url', 'execute_url', 'mcp'].map((s) => s + '(*)')
  const rules = (extra = {}) =>
    writeFileSync(settings, JSON.stringify({ agentMode: '', permissions: { deny }, ...extra }))
  rules()
  writeFileSync(
    executable,
    `#!${process.execPath}
const {createInterface}=require('node:readline')
const {appendFileSync,readFileSync}=require('node:fs')
if(process.argv[2]==='login' && process.argv[3]==='--status'){
 console.log('Signed in as '+readFileSync(process.env.HOME+'/identity','utf8')+' (Google OAuth).')
 process.exit()
}
if(process.argv[2]!=='acp'||process.env.RELAY_ANTIGRAVITY) process.exit(2)
const send=(packet)=>console.log(JSON.stringify({jsonrpc:'2.0',...packet}))
let pending
createInterface({input:process.stdin}).on('line',line=>{
  const {method,id,params}=JSON.parse(line)
  const reply=result=>send({id,result})
  if(method==='initialize')reply({protocolVersion:1,agentInfo:{name:'Antigravity ACP Server'},agentCapabilities:{}})
  const configOptions=[{id:'model',type:'select',currentValue:'gemini-helium',options:[{value:'gemini-helium',name:'Helium'}]}]
  if(method==='session/new')reply({sessionId:'private-session',configOptions})
  if(method==='session/set_config_option')reply({configOptions})
  if(method==='session/prompt'){
    const text=params.prompt[0].text
    appendFileSync(process.env.HOME+'/trace',JSON.stringify({text,cwd:process.cwd()})+'\\n')
    if(text.includes('Run tools')) send({method:'session/update',params:{sessionId:'private-session',update:{sessionUpdate:'tool_call'}}})
    if(text.includes('Please wait')) {pending=id;return}
    send({method:'session/update',params:{sessionId:'private-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'Test expiry.'}}}})
    reply({stopReason:'end_turn'})
  }
  if(method==='session/cancel')send({id:pending,result:{stopReason:'cancelled'}})
})
`,
    { mode: 0o700 },
  )
  s.env.RELAY_ANTIGRAVITY = JSON.stringify({ home, executable, accountId: 'reviewer' })
  const p = makeProject('Private repo', temporaryRepository(t), 'main')
  const result = 'Use a timer. Hidden paragraph.'
  p.workers = [{ id: 'w', name: 'A', role: 'Builder', chat: [] }]
  p.tasks = [
    {
      id: 't',
      title: 'Private title',
      result,
      at: 1,
      worker: 'w',
      deps: [],
      status: 'completed',
      attempts: [{ id: 'a', worker: 'w', turn: 'turn', status: 'completed', startedAt: 2, endedAt: 3 }],
    },
  ]
  p.issues = [
    {
      id: 'i',
      at: 4,
      task: 't',
      worker: 'w',
      title: 'Review',
      kind: 'review',
      result,
      closed: 'Accept result',
      acceptance: { at: 5, attempt: 'a', decisions: [] },
    },
  ]
  const db = new Store(s.db)
  db.save(p)
  db.close()
  return { s, home, p, trace, rules }
}

test('ACP requires a private profile and all deny rules, blocks hooks and never includes config diagnostics', (t) => {
  const { home, s, rules } = fixture(t)
  const read = () => configuredAntigravity(s.env.RELAY_ANTIGRAVITY)
  assert.ok(read().binding)
  assert.throws(
    () => configuredAntigravity(s.env.RELAY_ANTIGRAVITY.replace('reviewer', 'ghp_aaaaaaaaaaaaaaaaaaaa')),
    /deny rules/,
  )
  chmodSync(home, 0o755)
  assert.throws(read, /deny rules/)
  chmodSync(home, 0o700)
  for (const extra of [{ agentMode: 'auto' }, { permissions: { deny: ['command(*)'] } }, { hooks: {} }]) {
    rules(extra)
    assert.throws(read, (e) => e.message.includes('deny rules') && !e.message.includes(home))
  }
})

test('Relay host sends one selected excerpt to a scripted ACP executable, supports cancellation and never resubmits on restart', async (t) => {
  const { s, p, trace, rules } = fixture(t)
  const url = await s.start()
  const state = await s.state()
  assert.equal(state.antigravity.account, 'reviewer')
  assert.ok(!JSON.stringify(state.antigravity).includes(s.home))
  const call = async (fields) => {
    const r = await fetch(url + '/api/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({
        type: 'startAntigravityReview',
        project: p.id,
        key: id(),
        issue: 'i',
        attempt: 'a',
        binding: state.antigravity.binding,
        excerpt: 'Use a timer.',
        question: 'What should I test?',
        ...fields,
      }),
    })
    const body = await r.json()
    if (!r.ok) throw new Error(body.error)
    return body.result
  }
  const status = async () => (await s.state()).projects[0].issues[0].secondOpinion
  for (const patch of [
    { binding: 'stale' },
    { excerpt: 'unaccepted' },
    { attempt: 'other' },
    { question: 'password="secret"' },
  ])
    await assert.rejects(call(patch), /accepted excerpt/)
  rules({ agentMode: 'auto' })
  await assert.rejects(call({}), /deny rules/)
  rules()
  assert.ok(!existsSync(trace))
  const first = await call({ question: 'Please wait' })
  await until(() => existsSync(trace))
  await call({ type: 'stopAntigravityReview', review: first })
  await until(async () => (await status()).status === 'cancelled')
  const blocked = await call({ previous: first, question: 'Run tools' })
  await until(async () => (await status()).status === 'interrupted')
  assert.equal((await status()).text, undefined)
  const request = { key: id(), previous: blocked }
  const second = await call(request)
  await until(async () => (await status()).status === 'completed')
  assert.equal((await status()).text, 'Test expiry.')
  await s.stop()
  await s.start()
  assert.notEqual((await s.state()).antigravity.binding, state.antigravity.binding)
  assert.equal(await call(request), second)
  assert.equal((await status()).text, 'Test expiry.')
  await assert.rejects(call({ ...request, key: id() }), /accepted excerpt/)
  const rows = readFileSync(trace, 'utf8')
    .trim()
    .split('\n')
    .map((x) => JSON.parse(x))
  assert.equal(rows.length, 3)
  assert.notEqual(rows[0].cwd, rows[1].cwd)
  for (const { text, cwd } of rows) {
    assert.ok(text.includes('Use a timer.'))
    assert.doesNotMatch(text, /Hidden paragraph|Private title|Private repo/)
    assert.notEqual(cwd, p.cwd)
    assert.ok(!existsSync(cwd))
  }
})

test('a project-local temp directory cannot become the ACP review workspace', async (t) => {
  const { s, p, trace } = fixture(t)
  s.env.TMPDIR = p.cwd
  const url = await s.start()
  const { antigravity } = await s.state()
  const response = await fetch(url + '/api/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: url },
    body: JSON.stringify({
      type: 'startAntigravityReview',
      project: p.id,
      key: id(),
      issue: 'i',
      attempt: 'a',
      binding: antigravity.binding,
      excerpt: 'Use a timer.',
      question: 'What should I test?',
    }),
  })
  assert.equal(response.status, 200)
  await until(async () => (await s.state()).projects[0].issues[0].secondOpinion?.status === 'interrupted')
  assert.equal(existsSync(trace), false)
})

test('Gemini rechecks the Google identity before sending and expires approval on a profile change', async (t) => {
  const { s, home, trace } = fixture(t)
  const { Subagents } = await import('../server/providers/subagents.mjs')
  const { configuredGemini } = await import('../server/providers/antigravity/profiles.mjs')
  const raw = JSON.parse(s.env.RELAY_ANTIGRAVITY)
  const configure = (rows) => configuredGemini([], { RELAY_GEMINI_ACCOUNTS: JSON.stringify(rows) })
  assert.throws(() => configure([raw, raw]))
  const router = new Subagents({ client: {}, projects: [], changed() {} }, { gemini: configure([raw]) })
  const login = (email) => writeFileSync(join(home, 'identity'), email)
  login('alpha@example.invalid')
  await router.refresh()
  const snapshot = router.snapshot()
  assert(!JSON.stringify(snapshot).includes('alpha@'))
  const key = snapshot.at(-1).choices[0].key
  const [route] = router.resolve([key])
  assert.equal(await router.answer(route, 'Expected brief', {}, () => {}), 'Test expiry.')
  login('beta@example.invalid')
  await assert.rejects(router.answer(route, 'Must not send', {}, () => {}))
  assert.throws(() => router.resolve([key]))
  await router.refresh()
  assert.notEqual(router.snapshot().at(-1).choices[0].key, key)
  const sent = readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(
    sent.map((r) => r.text),
    ['Expected brief'],
  )
  assert(!existsSync(sent[0].cwd))
})
