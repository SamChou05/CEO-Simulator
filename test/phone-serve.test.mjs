// The only executable named tailscale on PATH is a disposable CLI fixture.
// Real PTY, child lifetimes and loopback HTTP. No tailnet or device involved.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const host = 'desk.test.ts.net:9443'
const login = 'dev@example.test'
const headers = {
  host,
  origin: 'https://' + host,
  'x-forwarded-host': host,
  'x-forwarded-proto': 'https',
  'tailscale-user-login': login,
  'content-type': 'application/json',
}

function post(port, path, data = {}, overrides = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: '127.0.0.1', port, path, method: 'POST', headers: { ...headers, ...overrides } },
      (res) => {
        let body = ''
        res.on('data', (data) => (body += data))
        res.on('end', () => resolve({ status: res.statusCode, data: JSON.parse(body) }))
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}

async function waitFor(probe) {
  for (let i = 0; i < 300; i++) {
    const result = probe()
    if (result) return result
    await delay(40)
  }
  assert.fail('Expected a phone service lifecycle event')
}

async function start(t, mode) {
  const { default: pty } = await import('node-pty')
  const home = mkdtempSync(join(tmpdir(), 'relay-serve-'))
  const file = (name) => join(home, name)
  symlinkSync(process.execPath, file('node'))
  writeFileSync(file('tailscale'), '#!/bin/sh\nexec "$HOME/node" "$HOME/mock.cjs" "$@"\n', { mode: 0o700 })
  writeFileSync(
    file('mock.cjs'),
    `
    const fs = require('node:fs')
    const path = name => require('node:path').join(process.env.HOME, name)
    const args = process.argv.slice(2)
    const mode = ${JSON.stringify(mode)}
    if(process.env.RELAY_DB || process.env.FIXTURE_SECRET) process.exit(1)
    if(args.join(' ') === 'status --json') {
      console.log(JSON.stringify({
        BackendState: 'Running',
        Self: { UserID: 1, Online:true, DNSName:'desk.test.ts.net.', Tags:mode === 'tagged' ? ['tag:test'] : [] },
        User:{1:{LoginName:'dev@example.test'}},
      }))
    } else if(args.join(' ') === 'serve status --json') {
      console.log(JSON.stringify(mode === 'conflict' ? {Foreground:{session:{TCP:{9443:{HTTPS:true}}}}} : {}))
    } else {
      fs.writeFileSync(path('args'), JSON.stringify(args))
      fs.writeFileSync(path('pid'), String(process.pid))
      process.on('SIGTERM', () => {
        fs.writeFileSync(path('stopped'), 'true')
        process.exit(0)
      })
      console.log(mode === 'public' ? 'Available on the internet:' : 'Available within your tailnet:')
      console.log('https://desk.test.ts.net:9443/')
      console.log('|-- proxy ' + args[2])
      setInterval(() => { if(fs.existsSync(path('drop'))) process.exit(1) }, 30)
    }
  `,
  )
  const main = createServer()
  main.listen(0, '127.0.0.1')
  await once(main, 'listening')
  const port = main.address().port
  await new Promise((resolve) => main.close(resolve))
  const terminal = pty.spawn(process.execPath, ['server/index.mjs'], {
    cols: 180,
    rows: 24,
    env: {
      HOME: home,
      PATH: home,
      PORT: String(port),
      RELAY_DB: ':memory:',
      CODEX_BIN: file('missing'),
      RELAY_PHONE_TAILSCALE: '1',
      FIXTURE_SECRET: 'private',
    },
  })
  let output = ''
  terminal.onData((chunk) => (output += chunk))
  let exited = false
  terminal.onExit(() => (exited = true))
  t.after(async () => {
    if (!exited) terminal.kill('SIGTERM')
    await waitFor(() => exited)
    rmSync(home, { recursive: true, force: true })
  })
  const line = (pattern) => waitFor(() => pattern.exec(output))
  const read = (name) => readFileSync(file(name), 'utf8')
  return { terminal, line, read, file, port, output: () => output }
}

const options = { skip: !['darwin', 'linux'].includes(process.platform) }
test(
  'private Serve forwards only the phone listener and needs the owner, HTTPS, pairing and a current session',
  options,
  async (t) => {
    const { terminal, line, read, file, port, output } = await start(t, 'ok')
    await line(/Relay phone at https:\/\/desk\.test\.ts\.net:9443\. Type pair/)
    const args = JSON.parse(read('args'))
    assert.deepEqual(args.slice(0, 2), ['serve', '--https=9443'])
    assert.equal(args.length, 3)
    assert.match(args[2], /^http:\/\/127\.0\.0\.1:\d+$/)
    const phone = Number(new URL(args[2]).port)
    assert.notEqual(phone, port)
    assert.equal((await fetch(args[2])).status, 403)
    assert.equal((await post(phone, '/api/state')).status, 404)
    assert.equal((await post(phone, '/status')).status, 401)
    terminal.write('pair\r')
    const [, code] = await line(/One-use code \(2 minutes\)  ([\w-]{22})/)
    for (const overrides of [
      { host: 'attacker.invalid' },
      { origin: 'http://' + host },
      { 'x-forwarded-host': 'other.test.ts.net:9443' },
      { 'x-forwarded-proto': 'http' },
      { 'tailscale-user-login': 'guest@example.test' },
      { 'tailscale-user-login': '' },
      { 'tailscale-funnel-request': 'true' },
      { 'sec-fetch-site': 'cross-site' },
    ])
      assert.equal((await post(phone, '/pair', { code }, overrides)).status, 403)
    const paired = await post(phone, '/pair', { code })
    assert.equal(paired.status, 200)
    assert.equal((await post(phone, '/pair', { code })).status, 401)
    const auth = { authorization: 'Bearer ' + paired.data.token }
    assert.equal((await post(phone, '/status', {}, auth)).status, 200)
    assert.equal(
      (await post(phone, '/status', {}, { ...auth, 'tailscale-user-login': 'guest@example.test' })).status,
      403,
    )
    assert.ok(!output().includes(paired.data.token) && !output().includes(login))
    writeFileSync(file('drop'), '')
    await line(/Phone access disabled/)
    await assert.rejects(post(phone, '/status', {}, auth))
    assert.ok((await fetch('http://127.0.0.1:' + port)).ok)
  },
)

for (const mode of ['tagged', 'conflict', 'public'])
  test('Serve fails closed for ' + mode, options, async (t) => {
    const { line, file, output } = await start(t, mode)
    await line(/Phone access disabled/)
    assert.ok(!output().includes('Type pair'))
    assert.equal(existsSync(file('args')), mode === 'public')
    if (mode === 'public') assert.ok(existsSync(file('stopped')))
  })

test('a Relay crash tears down the foreground tunnel', options, async (t) => {
  const { terminal, line, read } = await start(t, 'ok')
  await line(/Type pair/)
  const pid = Number(read('pid'))
  terminal.kill('SIGKILL')
  await waitFor(() => {
    try {
      process.kill(pid, 0)
    } catch (error) {
      return error.code === 'ESRCH'
    }
  })
})
