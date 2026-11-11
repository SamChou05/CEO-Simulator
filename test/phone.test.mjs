// Local loopback HTTP + memory SQLite only. No SSH tunnel, phone or provider.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { companion } from './helpers/phone.mjs'

async function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  store.save(makeProject('Garden', '/private/checkout', 'main'))
  const c = new Coordinator(store, new EventEmitter())
  const [p] = c.projects
  c.projects.push({ ...makeProject('Demo', '/demo', 'main'), demo: true })
  let now = Date.now()
  return { p, c, store, tick: (ms) => (now += ms), ...(await companion(t, c, () => now)) }
}

test('phone requires a short-lived single-use code and exact same origin on its own listener', async (t) => {
  const { server, origin, post, invite, pair, revoke, tick } = await fixture(t)
  assert.equal(server.address().address, '127.0.0.1')
  const html = await fetch(origin)
  assert.equal(html.headers.get('cache-control'), 'no-store')
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(html.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(origin + '/api/state')).status, 404)
  assert.equal((await fetch(origin + '/status')).status, 404)
  assert.equal((await post('/status')).status, 401)
  const expired = invite()
  tick(120000)
  assert.equal((await post('/pair', { code: expired })).status, 401)
  const spent = invite()
  for (let i = 0; i < 5; i++) assert.equal((await post('/pair', { code: 'nope' })).status, 401)
  assert.equal((await post('/pair', { code: spent })).status, 401)
  const code = invite()
  assert.equal((await post('/pair', { code }, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await post('/pair', { code }, { 'content-type': 'text/plain' })).status, 403)
  assert.equal((await post('/pair', { code })).status, 200)
  assert.equal((await post('/pair', { code })).status, 401)
  assert.equal((await post('/status', {}, { origin: 'null' })).status, 403)
  assert.equal((await post('/status', {}, { authorization: 'Bearer unknown' })).status, 401)
  assert.equal((await post('/status')).status, 200)
  assert.equal((await post('/api/action', { type: 'pause' })).status, 404)
  assert.equal((await post('/status', { extra: 'x'.repeat(1024) })).status, 400)
  tick(900000)
  assert.equal((await post('/status')).status, 401)
  assert.equal(await pair(), 200)
  invite()
  assert.equal((await post('/status')).status, 401)
  assert.equal(await pair(), 200)
  revoke()
  assert.equal((await post('/status')).status, 401)
  assert.equal(await pair(), 200)
  assert.equal((await post('/disconnect')).status, 200)
  assert.equal((await post('/status')).status, 401)
})

test('phone status excludes checkout, permissions and logs, and pause requires an exact fresh confirmation', async (t) => {
  const { p, c, store, tick, post, pair } = await fixture(t)
  p.issues.push({ id: 'question', kind: 'approval', request: 3, title: 'private command' })
  p.events.push({ text: 'private log' })
  assert.equal(await pair(), 200)
  const status = async () => (await post('/status')).result.projects
  const projects = await status()
  const { pause } = projects[0]
  assert.match(pause, /^[a-f0-9]{64}$/)
  assert.deepEqual(projects, [{ name: 'Garden', active: 0, attention: 1, paused: false, reviews: [], pause }])
  assert.equal((await post('/inspect', { id: 'question' })).status, 409)
  assert.equal((await post('/confirm', { ticket: pause })).status, 409)
  const inspect = async () => (await post('/inspect', { id: pause })).result
  const { card, ticket } = await inspect()
  assert.deepEqual(card, { kind: 'pause', project: 'Garden' })
  assert.equal((await post('/confirm', { ticket, paused: false })).status, 400)
  tick(60000)
  assert.equal((await post('/confirm', { ticket })).status, 409)
  const stale = await inspect()
  p.queueRevision = 2
  assert.equal((await post('/confirm', { ticket: stale.ticket })).status, 409)
  assert.equal(!!p.paused, false)
  const same = makeProject('Garden', '/other', 'main')
  c.projects.push(same)
  assert.equal((await status())[0].pause, undefined)
  c.projects.pop()
  const fresh = (await post('/inspect', { id: (await status())[0].pause })).result
  assert.equal((await post('/confirm', { ticket: fresh.ticket })).status, 200)
  assert.equal((await post('/confirm', { ticket: fresh.ticket })).status, 409)
  assert.equal((await status())[0].pause, undefined)
  assert.ok(p.paused)
  const [saved] = store.load()
  assert.ok(saved.paused)
  assert.match(saved.events[0].text, /from paired phone/)
  assert.ok(!JSON.stringify(saved).includes(fresh.ticket))
})

test('phone UI pairs, shows generic alerts, cancels or confirms pause, and forgets credentials on reload', async (t) => {
  const { p, origin, invite } = await fixture(t)
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, hasTouch: true })
  page.setDefaultTimeout(5000)
  const urls = []
  const errors = []
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    urls.push(url)
    return url.origin === origin ? route.continue() : route.abort()
  })
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    window.alertsShown = []
    window.Notification = class {
      static permission = 'default'
      static async requestPermission() {
        return (this.permission = 'granted')
      }
      constructor(title, { body }) {
        window.alertsShown.push([title, body])
      }
    }
  })
  const tap = (name) => page.getByRole('button', { name, exact: true }).tap()
  await page.clock.install()
  await page.goto(origin)
  await page.getByLabel('One-time code').fill(invite())
  await tap('Pair for 15 minutes')
  await page.getByRole('heading', { name: 'Garden' }).waitFor()
  assert.equal(await page.evaluate(() => document.body.scrollWidth), 320)
  await tap('Enable alerts')
  p.issues.push({ id: 'hidden', kind: 'approval', title: 'sensitive question' })
  await tap('Refresh')
  await page.getByText('New decisions need your attention.').waitFor()
  assert.deepEqual(await page.evaluate(() => window.alertsShown), [
    ['Relay', 'Review pending work in Relay.'],
  ])
  await tap('Pause queue')
  await page.getByRole('button', { name: 'Confirm pause' }).waitFor()
  await page.clock.fastForward(61000)
  await page.getByText(/Confirmation expired/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Confirm pause' }).count(), 0)
  await tap('Back to projects')
  assert.equal(!!p.paused, false)
  await tap('Pause queue')
  await tap('Confirm pause')
  await page.getByText(/Paused · 0 active/).waitFor()
  assert.ok(p.paused)
  assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0)
  assert.deepEqual(await page.context().cookies(), [])
  assert.ok(urls.every((url) => url.origin === origin && !url.search && !url.hash))
  await page.reload()
  await page.getByRole('heading', { name: 'Pair this device' }).waitFor()
  assert.deepEqual(errors, [])
})

test('interactive opt-in issues and revokes a one-use phone code without exposing the Relay API', async (t) => {
  if (!['darwin', 'linux'].includes(process.platform)) return t.skip('Needs a POSIX terminal')
  const { default: pty } = await import('node-pty')
  const { once } = await import('node:events')
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { createServer } = await import('node:net')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { setTimeout: delay } = await import('node:timers/promises')
  const home = mkdtempSync(join(tmpdir(), 'relay-phone-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const listeners = [createServer(), createServer()]
  const [main, phone] = await Promise.all(
    listeners.map(async (server) => {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      return String(server.address().port)
    }),
  )
  await Promise.all(listeners.map((server) => new Promise((resolve) => server.close(resolve))))
  const term = pty.spawn(process.execPath, ['server/index.mjs'], {
    cols: 180,
    rows: 30,
    env: {
      PORT: main,
      RELAY_PHONE_PORT: phone,
      RELAY_DB: ':memory:',
      CODEX_BIN: join(home, 'unavailable'),
      HOME: home,
      PATH: '/usr/bin:/bin',
    },
  })
  let output = ''
  let running = true
  const exited = new Promise((resolve) =>
    term.onExit(() => {
      running = false
      resolve()
    }),
  )
  t.after(async () => {
    if (running) {
      term.kill('SIGKILL')
      await exited
    }
  })
  term.onData((data) => (output += data))
  async function line(regex) {
    const deadline = performance.now() + 10000
    while (running && performance.now() < deadline) {
      const found = regex.exec(output)
      if (found) return found
      await delay(30)
    }
    assert.fail('Missing interactive terminal response')
  }
  const origin = 'http://127.0.0.1:' + phone
  const headers = { origin, 'content-type': 'application/json' }
  await line(/Type pair/)
  assert.ok(!output.includes('One-use code'))
  assert.equal((await fetch(origin + '/api/state')).status, 404)
  term.write('pair\r')
  const [, code] = await line(/One-use code \(2 minutes\)  ([\w-]{22})/)
  const connected = await fetch(origin + '/pair', { method: 'POST', headers, body: JSON.stringify({ code }) })
  assert.equal(connected.status, 200)
  const { token } = await connected.json()
  headers.authorization = 'Bearer ' + token
  const status = async () => (await fetch(origin + '/status', { method: 'POST', headers, body: '{}' })).status
  assert.equal(await status(), 200)
  term.write('unpair\r')
  await line(/Phone access revoked/)
  assert.equal(await status(), 401)
  assert.ok(!output.includes(token))
  term.kill('SIGTERM')
  await exited
})
