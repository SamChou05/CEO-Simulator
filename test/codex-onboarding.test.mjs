import assert from 'node:assert/strict'
import { once } from 'node:events'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { codexOnboarding } from '../server/accounts/onboarding.mjs'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Codex } from '../server/codex.mjs'
import { LoginReviews } from '../server/accounts/login-review.mjs'
import { Store } from '../server/store.mjs'

function fixture(t) {
  const original = process.env
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'relay-codex-signin-')))
  const cli = join(root, 'codex')
  process.env = {
    PATH: original.PATH,
    HOME: root,
    CODEX_BIN: cli,
    OPENAI_API_KEY: 'SENSITIVE',
    CODEX_API_KEY: 'SENSITIVE',
  }
  writeFileSync(
    cli,
    '#!' +
      process.execPath +
      '\n' +
      `
const fs=require('node:fs')
const path=require('node:path')
const home=process.env.CODEX_HOME || path.join(process.env.HOME,'.codex')
const name=path.basename(path.dirname(home))
const auth=path.join(home,'fake-login')
if (process.env.CODEX_HOME && (process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY)) process.exit(3)
if (process.argv[2]==='login') {
  if(process.cwd()!==home)process.exit(2)
  console.log('SENSITIVE login URL')
  if(name==='cancel') setTimeout(()=>process.exit(1),60000)
  else if(name==='retry' && !fs.existsSync(path.join(home,'first'))) {
    fs.writeFileSync(path.join(home,'first'),'attempt')
    process.exit(1)
  } else fs.writeFileSync(auth,name+'@example.org')
} else {
  fs.mkdirSync(home,{recursive:true,mode:0o700})
  require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
    const {id,method}=JSON.parse(line)
    if(id==null)return
    const account=name==='apikey'?{type:'apiKey'}:
      fs.existsSync(auth)?{type:'chatgpt',email:fs.readFileSync(auth,'utf8')}:null
    const result={
      'account/read':{account,requiresOpenaiAuth:true},
      'config/read':{config:{model_provider:name==='custom'?'other':'openai'}},
      'model/list':{data:[{model:'fixture-model',displayName:'Fixture',isDefault:true}]},
      'thread/start':{thread:{id:'native'}}
    }[method] || {}
    console.log(JSON.stringify({id,result}))
  })
}
`,
    { mode: 0o700 },
  )
  const store = new Store(':memory:')
  let pool, clients
  async function stop() {
    if (!pool) return
    const exited = clients.flatMap((c) => (c.proc ? [once(c.proc, 'exit')] : []))
    pool.close()
    await Promise.all(exited)
    pool = undefined
  }
  t.after(async () => {
    await stop()
    store.close()
    process.env = original
    rmSync(root, { recursive: true, force: true })
  })
  async function boot() {
    await stop()
    const profiles = codexOnboarding()
    const entries = [
      { id: 'default', name: 'Default', client: new Codex() },
      ...profiles.accounts.map(({ id, name, home }) => ({
        id,
        name,
        client: new Codex({ home, subscriptionOnly: true }),
      })),
    ]
    clients = entries.map((e) => e.client)
    pool = new CodexPool(entries)
    const attach = pool.addSubscription.bind(pool)
    pool.addSubscription = (entry) => {
      clients.push(entry.client)
      attach(entry)
    }
    const holds = new LoginReviews(store, pool)
    await pool.connect()
    const login = (...args) => profiles.login(pool, ...args)
    return { profiles, pool, login, holds }
  }
  return { root, boot, store }
}

test('two managed ChatGPT logins attach without replacing Default and survive a host restart', async (t) => {
  const { boot, root } = fixture(t)
  const { pool, profiles, login } = await boot()
  assert.equal(profiles.enabled, true)
  assert.equal(pool.forAccount().signedIn, false)
  const first = login('work')
  await assert.rejects(login('two'), /Wait/)
  const work = await first
  assert.equal(work.signedIn, true)
  const two = await login('two')
  assert.notEqual(work.id, two.id)
  await assert.rejects(login('work'), /Already/)
  assert.equal(pool.accounts().length, 3)
  assert.equal(pool.forAccount().signedIn, false)
  for (const { id, name, home } of profiles.accounts) {
    assert.equal(statSync(home).mode & 0o777, 0o700)
    assert.equal(readFileSync(join(home, 'fake-login'), 'utf8'), name + '@example.org')
    const acct = pool.forAccount(id)
    assert.equal(acct.accountDefault, 'fixture-model')
    assert.equal(pool.accountOf((await acct.rpc('thread/start', {})).thread.id), id)
  }
  const status = JSON.stringify(pool.accounts())
  assert.ok(!status.includes(root))
  assert.doesNotMatch(status, /example.org|SENSITIVE/)
  const restart = await boot()
  for (const { id } of [work, two]) assert.ok(restart.pool.forAccount(id).signedIn)
  assert.deepEqual(restart.profiles.accounts.map((a) => a.id).sort(), [work.id, two.id].sort())
})

test('failed and canceled sign-in can be retried, and a non-ChatGPT provider never becomes ready', async (t) => {
  const { boot } = fixture(t)
  const { pool, login, profiles } = await boot()
  await assert.rejects(login('retry'), /verify/)
  const { id } = await login('retry')
  assert.ok(pool.forAccount(id).signedIn)
  const controller = new AbortController()
  const cancel = login('cancel', controller.signal)
  controller.abort()
  await assert.rejects(cancel, /verify/)
  for (const name of ['apikey', 'custom']) {
    await assert.rejects(login(name), /verify/)
    const row = pool.accounts().find((a) => a.name === name)
    assert.equal(row.signedIn, false)
    assert.deepEqual(row.models, [])
  }
  assert.equal(profiles.accounts.length, 4)
  assert.ok(pool.forAccount(id).signedIn)
})

test('managed homes reject aliases, checkout paths, conflicting labels and explicit configuration', async (t) => {
  const { root, boot } = fixture(t)
  const { login, profiles } = await boot()
  for (const name of ['Default', 'default', 'root/child', '../claim', 'sk-fixture', 'ghp_forbidden', null]) {
    await assert.rejects(login(name), /label/)
  }
  await assert.rejects(login('google', undefined, [{ name: 'Google' }]), /already/)
  await assert.rejects(login('other', undefined, [{ home: root }]), /private/)
  assert.equal(profiles.accounts.length, 0)
  chmodSync(process.env.CODEX_BIN, 0o777)
  await assert.rejects(login('bad-cli'), /executable/)
  chmodSync(process.env.CODEX_BIN, 0o700)
  await login('work')
  const [{ home }] = profiles.accounts
  renameSync(home, home + '-renamed')
  symlinkSync(join(root, '.codex'), home)
  await assert.rejects(login('work'), /private/)
  assert.throws(() => codexOnboarding(), /private/)
  for (const configured of [{ RELAY_DB: ':memory:' }, { RELAY_CODEX_ACCOUNTS: '[]' }]) {
    const original = process.env
    process.env = { ...original, ...configured }
    const custom = codexOnboarding()
    assert.equal(custom.enabled, false)
    assert.deepEqual(custom.accounts, [])
    await assert.rejects(custom.login(null, 'work'), /startup/)
    process.env = original
  }
  mkdirSync(join(root, '.git'))
  await assert.rejects(login('other'), /private/)
})

test('dynamic profiles participate in login review and cannot replace a held login', async (t) => {
  const { boot, store } = fixture(t)
  const { pool, login, profiles } = await boot()
  const { id } = await login('studio')
  writeFileSync(join(profiles.accounts[0].home, 'fake-login'), 'different@example.org')
  await assert.rejects(pool.refreshSubscription(id), /different login/)
  assert.ok(store.hasLoginHold(id))
  await assert.rejects(login('studio'), /original/)
  const restart = await boot()
  assert.ok(
    restart.holds.snapshot({ accounts: restart.pool.accounts() }).accounts.find((x) => x.id === id)
      .loginReview,
  )
  await assert.rejects(restart.login('studio'), /original/)
})
