import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { configuredAccounts } from '../server/accounts/config.mjs'

function fixture(t) {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'relay-accounts-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const primary = join(root, '.codex')
  const one = join(root, 'Private Home')
  const two = join(root, 'Studio')
  const alias = join(root, 'alias')
  for (const path of [primary, one, two]) mkdirSync(path)
  symlinkSync(one, alias)
  const env = { HOME: root, PATH: dirname(process.execPath), CODEX_BIN: join(root, 'stub.cjs') }
  const parse = (list, extra) =>
    configuredAccounts({ ...env, ...extra, RELAY_CODEX_ACCOUNTS: JSON.stringify(list) })
  return { env, parse, primary, one, two, alias }
}

test('only additional homes get IDs, stable across labels, aliases and ordering', (t) => {
  const { env, parse, one, two, alias } = fixture(t)
  assert.deepEqual(configuredAccounts(env), [])
  assert.deepEqual(parse([]), [])
  const [a, b] = parse([
    { name: ' Studio ', home: alias },
    { name: 'Review', home: two },
  ])
  const expected = 'codex_' + createHash('sha256').update(one).digest('hex').slice(0, 24)
  assert.deepEqual(a, { id: expected, name: 'Studio', home: one })
  assert.notEqual(a.id, b.id)
  assert.deepEqual(
    parse([
      { name: 'Other', home: two },
      { name: 'New', home: one },
    ]).map((x) => x.id),
    [b.id, a.id],
  )
})

test('reject malformed entries, secrets and aliases including both default home choices', (t) => {
  const { env, parse, primary, one, two, alias } = fixture(t)
  const file = join(env.HOME, 'file')
  writeFileSync(file, '')
  const first = { name: 'One', home: one }
  for (const list of [
    null,
    {},
    1,
    [null],
    [first, {}],
    [{ ...first, name: ' ' }],
    [{ ...first, name: 'Default' }],
    [{ ...first, name: 'One\nTwo' }],
    [{ ...first, token: 'SENSITIVE' }],
    [{ ...first, home: 4 }],
    ...['relative', join(one, 'missing'), file, primary].map((home) => [{ ...first, home }]),
    [first, { name: 'Two', home: alias }],
    [first, { name: 'one', home: two }],
  ])
    assert.throws(
      () => parse(list),
      (error) => {
        assert.match(error.message, /Invalid RELAY_CODEX_ACCOUNTS/)
        assert.ok(!error.message.includes(env.HOME))
        assert.doesNotMatch(error.message, /SENSITIVE/)
        return true
      },
    )
  assert.throws(() => parse([first], { CODEX_HOME: alias }), /unique/)
  assert.equal(existsSync(join(one, 'missing')), false)
})

test('configuration errors stop boot before opening the database or launching a client', (t) => {
  const { env, one } = fixture(t)
  const db = join(env.HOME, 'store.sqlite')
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../server/index.mjs', import.meta.url))],
    {
      cwd: env.HOME,
      env: { ...env, PORT: '0', RELAY_DB: db, RELAY_CODEX_ACCOUNTS: 'SENSITIVE ' + one },
      encoding: 'utf8',
      timeout: 5000,
    },
  )
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Invalid RELAY_CODEX_ACCOUNTS/)
  assert.doesNotMatch(result.stderr, /SENSITIVE|Private Home/)
  assert.equal(existsSync(db), false)
})

test('concurrent CLI children use separate homes without mutating the parent environment', (t) => {
  const { env, one, two, primary } = fixture(t)
  writeFileSync(
    env.CODEX_BIN,
    `#!/usr/bin/env node
const {createInterface}=require('node:readline')
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method}=JSON.parse(line)
  if(id==null)return
  const result=method==='probe' ? {
    home:process.env.CODEX_HOME,
    list:'RELAY_CODEX_ACCOUNTS' in process.env,
    key:'OPENAI_API_KEY' in process.env || 'CODEX_API_KEY' in process.env,
  } : {}
  console.log(JSON.stringify({id,result}))
})`,
    { mode: 0o700 },
  )
  const module = new URL('../server/codex.mjs', import.meta.url).href
  const script = `
    import assert from 'node:assert/strict'
    import {once} from 'node:events'
    import {renameSync,symlinkSync} from 'node:fs'
    import {Codex} from ${JSON.stringify(module)}
    const homes=JSON.parse(process.env.RELAY_CODEX_ACCOUNTS)
    const initial=process.env.CODEX_HOME
    const clients=[new Codex({pinDefault:true}),...homes.map(({home})=>new Codex({home}))]
    try {
      await Promise.all(clients.map(client=>client.connect()))
      const probes=await Promise.all(clients.map(client=>client.rpc('probe',{})))
      const stopped=once(clients[1].proc,'exit')
      clients[1].close()
      await stopped
      renameSync(homes[0].home, homes[0].home+'-old')
      symlinkSync(homes[1].home,homes[0].home)
      await assert.rejects(clients[1].connect(),/home changed/)
      assert.equal(clients[1].proc,null)
      renameSync(initial, initial+'-old')
      symlinkSync(homes[1].home,initial)
      await assert.rejects(clients[0].refreshAccount(),/home changed/)
      await assert.rejects(clients[0].rpc('turn/start',{}),/home changed/)
      await assert.rejects(clients[0].rpc('turn/steer',{}),/home changed/)
      const stoppedDefault=once(clients[0].proc,'exit')
      clients[0].close()
      await stoppedDefault
      await assert.rejects(clients[0].connect(),/home changed/)
      await clients[2].refreshAccount()
      console.log(JSON.stringify([process.env.CODEX_HOME===initial,probes]))
    } finally {
      for(const client of clients)client.close()
    }
  `
  const accounts = JSON.stringify([
    { name: 'One', home: one },
    { name: 'Two', home: two },
  ])
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    cwd: env.HOME,
    env: {
      ...env,
      CODEX_HOME: primary,
      RELAY_CODEX_ACCOUNTS: accounts,
      OPENAI_API_KEY: 'fixture',
      CODEX_API_KEY: 'fixture',
    },
    encoding: 'utf8',
    timeout: 10000,
  })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    true,
    [
      { home: primary, list: false, key: true },
      { home: one, list: false, key: false },
      { home: two, list: false, key: false },
    ],
  ])
})
