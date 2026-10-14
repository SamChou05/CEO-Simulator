import { chromium } from 'playwright'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { relayServer } from './helpers/relay-server.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const cli = `#!/usr/bin/env node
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

test(
  'A reported login change survives Relay restart until the current profile review is confirmed',
  { timeout: 40000 },
  async (t) => {
    const relay = relayServer('login-review', { provider: 'fake.cjs' })
    let server, url
    t.after(async () => {
      await stop()
      await relay.cleanup()
    })
    const home = join(relay.home, 'work-profile')
    mkdirSync(home)
    writeFileSync(relay.env.CODEX_BIN, cli, { mode: 0o700 })
    relay.env.CODEX_HOME = relay.home
    relay.env.RELAY_CODEX_ACCOUNTS = JSON.stringify([{ name: 'Work', home }])
    writeFileSync(join(relay.home, 'login'), 'independent')
    const login = (value) => writeFileSync(join(home, 'login'), value)
    login('original')
    writeFileSync(join(home, 'work'), '')
    const trace = () => readFileSync(join(home, 'work'), 'utf8')
    async function stop() {
      if (!server || server.exitCode !== null || server.signalCode) return
      const closed = once(server, 'close')
      server.kill()
      await closed
    }
    const state = async () => (await fetch(url + '/api/state')).json()
    // Run the production bundle against a temporary server.
    async function boot() {
      await stop()
      const socket = createServer().listen(0, '127.0.0.1')
      await once(socket, 'listening')
      const port = socket.address().port
      await new Promise((resolve) => socket.close(resolve))
      url = 'http://127.0.0.1:' + port
      server = spawn(process.execPath, [fileURLToPath(new URL('../server/index.mjs', import.meta.url))], {
        env: { ...relay.env, PORT: String(port) },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      await until(async () => {
        assert.equal(server.exitCode, null, server.stderr.read()?.toString())
        const snapshot = await state().catch(() => null)
        return (
          snapshot?.accounts?.length === 2 &&
          snapshot.accounts[0].online &&
          (snapshot.accounts[1].online || !!snapshot.accounts[1].loginReview)
        )
      })
      return (await state()).accounts[1]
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
    const { id: accountId } = await boot()
    const project = await call('open', { cwd: temporaryRepository(t) })
    const act = (type, data) => call(type, { project, ...data })
    const current = async () => (await state()).projects.find((p) => p.id === project)
    const worker = await act('worker', { name: 'Reviewer', role: 'Developer', accountId })
    const other = await act('worker', { name: 'Independent', role: 'Developer' })
    await act('pauseWorker', { worker, paused: true, expectedRevision: 0 })
    const task = await act('task', { worker, title: 'Held assignment' })
    login('replacement')
    await call('reconnect')
    const changed = (await state()).accounts[1]
    assert.equal(changed.accountChanged, true)
    assert.equal(changed.loginReview, undefined)
    await act('pauseWorker', { worker, paused: false, expectedRevision: 1 })
    const held = async () => {
      const p = await current()
      assert.equal(trace(), '')
      assert.doesNotMatch(JSON.stringify(p), /loginReview|accountChanged|synthetic\.invalid/)
      assert.equal(p.tasks.find((x) => x.id === task).status, 'queued')
      assert.ok(!p.workers.find((x) => x.id === worker).codex)
    }
    await held()
    const first = await boot()
    await call('reconnect')
    const independent = await act('task', { worker: other, title: 'Independent work' })
    await until(async () => (await current()).tasks.find((x) => x.id === independent)?.attempts?.[0]?.turn)
    await held()
    assert.equal(first.accountChanged, true)
    assert.ok(typeof first.loginReview === 'string' && first.loginReview.length)
    const second = await boot()
    assert.ok(second.loginReview && second.loginReview !== first.loginReview)
    const confirm = (accountId, expectedLoginReview) =>
      call('confirmLogin', { accountId, expectedLoginReview, project })
    const browser = await chromium.launch()
    t.after(() => browser.close())
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
    page.setDefaultTimeout(5000)
    const errors = [],
      actions = []
    page.on('pageerror', (err) => errors.push(err.message))
    await page.route('**/*', (route) => {
      const req = route.request()
      if (new URL(req.url()).origin !== url) return route.abort()
      if (req.url() === url + '/api/action') actions.push(req.postDataJSON())
      return route.continue()
    })
    const button = (name) => page.getByRole('button', { name, exact: true })
    const settings = async () => {
      await page.locator('.side-bottom').getByText('Settings', { exact: true }).click()
      await button('Connection').click()
    }
    await page.goto(url)
    const reviewAccount = button('Review account')
    await reviewAccount.press('Enter')
    const open = button('Review sign-in for Work')
    await open.click()
    const confirmButton = button('Confirm sign-in')
    assert.ok(await confirmButton.isDisabled())
    await button('Cancel').click()
    login('original')
    const response = (type) =>
      page.waitForResponse((r) => r.url() === url + '/api/action' && r.request().postDataJSON().type === type)
    const refreshed = response('reconnect')
    await button('Refresh all').click()
    assert.equal((await refreshed).status(), 200)
    await assert.rejects(confirm(accountId, first.loginReview))
    await assert.rejects(confirm('default', second.loginReview))
    await held()
    const review = (await state()).accounts[1]
    assert.equal(review.accountChanged, true)
    assert.ok(review.loginReview)
    await open.press('Enter')
    const checkbox = page.getByRole('checkbox', { name: /I checked that Work/ })
    await checkbox.press('Space')
    assert.ok(await checkbox.isChecked())
    await held()
    const submitted = response('confirmLogin')
    await confirmButton.press('Enter')
    const result = await submitted
    assert.equal(result.status(), 200, await result.text())
    await open.waitFor({ state: 'detached' })
    await reviewAccount.waitFor({ state: 'detached' })
    await page.getByRole('heading', { name: 'Connection', exact: true }).waitFor()
    assert.equal(await page.locator('.pref-login-review').count(), 0)
    const posts = actions.filter((x) => x.type === 'confirmLogin')
    assert.equal(posts.length, 1)
    assert.equal(posts[0].accountId, accountId)
    assert.equal(posts[0].expectedLoginReview, review.loginReview)
    assert.ok(posts[0].key)
    assert.equal(posts[0].project, project)
    await until(async () => (await current()).tasks.find((x) => x.id === task)?.attempts?.[0]?.turn)
    await call('reconnect')
    const restored = (await state()).accounts[1]
    assert.equal(restored.loginReview, undefined)
    assert.equal(restored.accountChanged, undefined)
    assert.deepEqual(
      trace()
        .trim()
        .split('\n')
        .filter((x) => x.endsWith('turn/start')),
      ['original turn/start'],
    )
    assert.doesNotMatch(trace(), /replacement/)
    await page.reload()
    await settings()
    assert.equal(await page.locator('.pref-login-review').count(), 0)
    assert.equal((await current()).tasks.find((x) => x.id === task).attempts.length, 1)
    assert.equal(readFileSync(join(relay.home, 'work'), 'utf8').match(/independent turn\/start/g)?.length, 1)
    assert.deepEqual(errors, [])
    const records = JSON.stringify([await current(), await act('history')])
    assert.doesNotMatch(records, /synthetic\.invalid|loginReview|accountChanged/)
    assert.ok(!records.includes(review.loginReview))
  },
)
