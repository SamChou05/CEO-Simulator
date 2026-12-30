import assert from 'node:assert/strict'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { weeklyReport, offlineOutput, correction, fresh } from './helpers/weekly-report.mjs'

test('losing the single Codex connection while reviewing blocks approval and preserves fresh notes', async (t) => {
  const relay = relayServer('automation-disconnect', { built: true, provider: 'fixture.cjs' })
  const browser = await chromium.launch()
  t.after(() => relay.cleanup(browser))
  // Only the disposable CLI exits. Relay and the open review stay running.
  const offline = join(relay.home, 'offline')
  writeFileSync(
    relay.env.CODEX_BIN,
    `#!/usr/bin/env node
    const fs = require('node:fs')
    setInterval(() => { if (fs.existsSync(process.env.HOME + '/offline')) process.exit() }, 50).unref()
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (id == null) return
      let result = {}
      if (method === 'account/read') result = { account: { type: 'chatgpt', email: 'review@synthetic.invalid' }, requiresOpenaiAuth: true }
      if (method === 'model/list') result = { data: [] }
      if (method === 'config/read') result = { config: {} }
      console.log(JSON.stringify({ id, result }))
    })
  `,
    { mode: 0o700 },
  )
  const url = await relay.start()
  await poll(async () => (await relay.state()).signedIn, 'simulated Codex connection')
  const page = await browser.newPage()
  page.setDefaultTimeout(8500)
  const writes = []
  const endpoint = url + '/api/desks/automations'
  await page.route(endpoint, async (route) => {
    const { action } = route.request().postDataJSON()
    if (action !== 'inspect') writes.push(action)
    if (action === 'once') {
      // Drop the connection after the click but before Relay accepts the request.
      writeFileSync(offline, '')
      await poll(async () => !(await relay.state()).online, 'Codex disconnect')
    }
    await route.continue()
  })
  await page.goto(url + '/#start')
  await button(page, 'Writing routine').click()
  await page.getByRole('button', { name: /^Client update/ }).click()
  await button(page, 'Create workspace').click()
  await button(page, 'Automations').click()
  const fields = page.locator('.automation-fresh textarea')
  for (const [index, value] of fresh.entries()) await fields.nth(index).fill(value)
  await page.getByLabel('Next run', { exact: true }).fill('2099-02-09T10:00')
  const run = button(page, 'Run once')
  const schedule = button(page, 'Approve weekly schedule')
  assert.ok((await run.isEnabled()) && (await schedule.isEnabled()))
  const rejected = page.waitForResponse(
    (r) => r.url() === endpoint && r.request().postDataJSON().action === 'once',
  )
  await run.click()
  assert.equal((await rejected).status(), 409)
  await page.getByText('Default Codex is offline.', { exact: true }).waitFor()
  await page.getByText(/inputs have not been submitted/).waitFor()
  assert.ok((await run.isDisabled()) && (await schedule.isDisabled()))
  assert.deepEqual(await fields.evaluateAll((inputs) => inputs.map((input) => input.value)), fresh)
  await button(page, 'Close automations').click()
  await button(page, 'Keep for later').click()
  await page.reload()
  await button(page, 'Automations').click()
  await page.getByRole('button', { name: /^Reopen review/ }).click()
  assert.ok((await run.isDisabled()) && (await schedule.isDisabled()))
  await page.setViewportSize({ width: 840, height: 560 })
  const reconnect = button(page, 'Reconnect Codex')
  await button(page.getByRole('dialog', { name: 'Automations' }), 'Connection').press('Enter')
  await reconnect.and(page.locator(':focus')).waitFor()
  const checks = []
  await page.route(url + '/api/action', (route) => {
    const body = route.request().postDataJSON()
    if (body.type === 'reconnect') {
      checks.push(body)
      if (checks.length === 1)
        return route.fulfill({ status: 503, json: { error: 'Trial CLI unavailable.' } })
    }
    return route.continue()
  })
  await page.keyboard.press('Enter')
  await page.getByText(/Couldn’t reconnect/).waitFor()
  assert.ok((await run.isDisabled()) && (await schedule.isDisabled()))
  assert.deepEqual(await fields.evaluateAll((inputs) => inputs.map((input) => input.value)), fresh)
  rmSync(offline)
  await reconnect.press('Enter')
  await run.and(page.locator(':enabled')).waitFor()
  await page.getByRole('combobox', { name: 'Codex account' }).and(page.locator(':focus')).waitFor()
  assert.equal(checks.length, 2)
  for (const value of fresh) assert.ok(!JSON.stringify(checks).includes(value))
  assert.equal(await page.getByText(/Couldn’t reconnect/).count(), 0)
  assert.match(await page.getByLabel('Next run', { exact: true }).inputValue(), /^2099-02-09T10:00/)
  assert.ok(await schedule.isEnabled())
  assert.deepEqual(await fields.evaluateAll((inputs) => inputs.map((input) => input.value)), fresh)
  assert.deepEqual(writes, ['once'])
})

test('scheduled weekly report uses only fresh inputs and approved preferences with the loopback CLI', async (t) => {
  const { root, requests } = await isolated(t, () =>
    JSON.stringify({ title: 'Third report', output: offlineOutput }),
  )
  await weeklyReport({ offlineHome: root })
  assert.equal(requests.length, 1)
  const { inputs, routine } = JSON.parse(
    requests[0].input.findLast((row) => row.role === 'user').content[0].text,
  )
  assert.deepEqual(inputs, fresh)
  assert.ok(routine.instructions.endsWith(correction))
  assert.doesNotMatch(JSON.stringify(requests[0]), /EXCLUDED/)
})

async function reviewHost(t, respond = () => JSON.stringify({ title: 'Report', output: offlineOutput })) {
  const { root, requests } = await isolated(t, respond)
  const relay = relayServer('competing-reviews', { built: true })
  let context
  t.after(() => relay.cleanup(context))
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  const url = await relay.start()
  async function launch() {
    await poll(async () => {
      const state = await relay.state()
      return state.online && state.signedIn
    }, 'loopback account')
    context = await chromium.launchPersistentContext(join(relay.home, 'profile'))
    context.setDefaultTimeout(9500)
    return context
  }
  return { url, relay, requests, launch }
}

test('Cancel run stops only the current weekly draft and keeps the schedule through restart', async (t) => {
  const release = Promise.withResolvers()
  const { url, relay, requests, launch } = await reviewHost(t, async () => {
    await release.promise
    return JSON.stringify({ title: 'Late response', output: offlineOutput })
  })
  const context = await launch()
  try {
    const page = await context.newPage()
    await page.setViewportSize({ width: 840, height: 560 })
    await page.goto(url + '/#start')
    await button(page, 'Writing routine').click()
    await page.getByRole('button', { name: /^Client update/ }).click()
    await button(page, 'Create workspace').click()
    await button(page, 'Automations').click()
    const fields = page.locator('.automation-fresh textarea')
    for (const [index, value] of fresh.entries()) await fields.nth(index).fill(value)
    const due = new Date(Date.now() + 5000)
    due.setMilliseconds(0)
    const local = new Date(due.getTime() - due.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
    await page.getByLabel('Next run', { exact: true }).fill(local)
    await button(page, 'Approve weekly schedule').click()
    const cancel = button(page, 'Cancel run')
    await cancel.waitFor({ timeout: 30000 })
    await poll(() => requests.length, 'scheduled request')
    const response = page.waitForResponse(
      (res) =>
        res.url().endsWith('/api/desks/automations') && res.request().postDataJSON().action === 'cancel',
    )
    await cancel.press('Enter')
    const [job] = (await (await response).json()).result.jobs
    assert.equal(job.status, 'needs-input')
    due.setDate(due.getDate() + 7)
    assert.equal(job.dueAt, due.getTime())
    assert.deepEqual(job.plan.inputs, [])
    assert.equal(job.runs[0].status, 'cancelled')
    await page
      .getByRole('status')
      .filter({ hasText: /Run cancelled.*Supply fresh inputs/ })
      .waitFor()
  } finally {
    release.resolve()
  }
  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  const page = await (await launch()).newPage()
  await page.goto(url)
  await button(page, 'Automations').click()
  await button(page, 'Supply fresh inputs').waitFor()
  assert.deepEqual(
    await page.locator('.automation-supply textarea').evaluateAll((nodes) => nodes.map((n) => n.value)),
    fresh.map(() => ''),
  )
  await page.locator('.automation-runs summary').filter({ hasText: 'Cancelled' }).click()
  assert.equal(await button(page, 'Open as draft').count(), 0)
  await button(page, 'Disable').click()
  await page.getByText('Disabled', { exact: true }).waitFor()
  assert.equal(requests.length, 1)
})

test('two windows can approve a reopened review only once and keep the competing edits', async (t) => {
  const { url, requests, launch } = await reviewHost(t)
  const context = await launch()
  const a = await context.newPage()
  await a.goto(url + '/#start')
  await button(a, 'Writing routine').click()
  await a.getByRole('button', { name: /^Client update/ }).click()
  await button(a, 'Create workspace').click()
  await button(a, 'Automations').click()
  const input = a.getByRole('textbox', { name: 'Fresh Client and project' })
  const fields = a.locator('.automation-fresh textarea')
  for (const [index, value] of fresh.entries()) await fields.nth(index).fill(value)
  await a.getByLabel('Next run', { exact: true }).fill('2099-02-09T10:00')
  const b = await context.newPage()
  await b.goto(url)
  await button(b, 'Automations').click()
  await b.getByRole('button', { name: /^Reopen review/ }).click()
  const approve = (page) => button(page, 'Approve weekly schedule')
  const endpoint = url + '/api/desks/automations'
  const schedule = (request) => request.url() === endpoint && request.postDataJSON().action === 'schedule'
  const receipt = (page) => page.waitForResponse((response) => schedule(response.request()))
  // Both approve before either window can receive the other one's receipt.
  const release = Promise.withResolvers()
  await a.route(endpoint, async (route) => {
    if (schedule(route.request())) await release.promise
    await route.continue()
  })
  const delayed = receipt(a)
  const sent = a.waitForRequest(schedule)
  await input.fill('Edited only in the original window')
  await approve(a).click()
  await sent
  const [accepted] = await Promise.all([receipt(b), approve(b).click()]).finally(release.resolve)
  const stale = await delayed
  assert.equal(accepted.status(), 200)
  assert.equal(stale.status(), 409)
  const first = (await accepted.json()).result.jobs
  assert.equal(first.length, 1)
  assert.deepEqual(first[0].plan.inputs, fresh)
  assert.equal(first[0].reviewId, stale.request().postDataJSON().reviewId)
  assert.notEqual(first[0].id, stale.request().postDataJSON().id)
  const separate = button(a, 'Start a separate review')
  await separate.waitFor()
  assert.ok(await approve(a).isDisabled())
  assert.ok(await button(a, 'Run once').isDisabled())
  await a.reload()
  await button(a, 'Automations').click()
  await a.getByRole('button', { name: /^Reopen review/ }).click()
  await separate.waitFor()
  assert.equal(await input.inputValue(), 'Edited only in the original window')
  assert.ok(await approve(a).isDisabled())
  await separate.click()
  assert.equal(await input.inputValue(), 'Edited only in the original window')
  await input.fill(fresh[0])
  const [repeat] = await Promise.all([receipt(a), approve(a).click()])
  const jobs = (await repeat.json()).result.jobs
  assert.equal(jobs.length, 2)
  assert.notEqual(jobs[0].reviewId, jobs[1].reviewId)
  assert.equal(jobs[0].dueAt, jobs[1].dueAt)
  assert.deepEqual(jobs[0].plan, jobs[1].plan)
  assert.equal(requests.length, 0)
})

test('an excluded preference survives a late approval, Keep for later and a full restart without disclosure', async (t) => {
  const { url, relay, requests, launch } = await reviewHost(t)
  const space = 'custom-' + crypto.randomUUID()
  const endpoint = url + '/api/desks/automations'
  async function post(body, path = endpoint) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ space, ...body }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const routine = {
    name: 'Weekly report',
    instructions: 'Summarize the figures.',
    fields: ['Client', 'Figures'],
  }
  const routines = url + '/api/desks/routines'
  await post({ action: 'create', routine }, routines)
  await post({ action: 'learning', enabled: true })
  for (const week of [1, 2]) {
    const id = crypto.randomUUID()
    const entry = { id, title: 'Week ' + week, inputs: ['Fern', String(week)], output: 'Total ' + week }
    await post({ action: 'save', revision: 1, entry }, routines)
    await post({ action: 'correct', id, correction, expected: '' })
  }

  const open = async (context) => {
    const page = await context.newPage()
    await page.addInitScript((id) => sessionStorage.setItem('relay:desk', id), space)
    await page.goto(url)
    await button(page, 'Automations').click()
    return page
  }
  const figures = (page) => page.getByRole('textbox', { name: 'Fresh Figures' })
  const include = (page) => page.getByRole('checkbox', { name: 'Include preference' })
  const preference = (page) => page.getByRole('textbox', { name: 'Preference', exact: true })
  const reopen = (page) => page.getByRole('button', { name: /^Reopen review/ })
  const context = await launch()
  const a = await open(context)
  const release = Promise.withResolvers()
  const once = (req) => req.url() === endpoint && req.postDataJSON().action === 'once'
  await a.route(endpoint, async (route) => {
    if (once(route.request())) await release.promise
    await route.continue()
  })
  await a.getByRole('textbox', { name: 'Fresh Client' }).fill('Fern')
  await figures(a).fill('Third week')
  const sent = a.waitForRequest(once)
  await button(a, 'Run once').click()
  await sent
  const b = await open(context)
  const privateNote = '  EXCLUDED draft for next week\nKeep the appendix.  '
  try {
    await reopen(b).click()
    await include(b).check()
    await preference(b).fill(privateNote)
    await include(b).uncheck()
  } finally {
    release.resolve()
  }
  await button(b, 'Start a separate review').waitFor()
  await poll(async () => (await post({ action: 'inspect' })).jobs[0]?.status === 'complete', 'first report')
  await button(b, 'Close automations').click()
  await button(b, 'Keep for later').click()
  await button(b, 'Automations').click()
  await reopen(b).click()
  assert.equal(await figures(b).inputValue(), '')
  assert.equal(await include(b).isChecked(), false)
  await button(b, 'Close automations').click()
  await button(b, 'Keep for later').click()
  await context.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  const restored = await open(await launch())
  await reopen(restored).click()
  assert.equal(await include(restored).isChecked(), false)
  await include(restored).check()
  assert.equal(await preference(restored).inputValue(), privateNote)
  await include(restored).uncheck()
  await restored.getByRole('textbox', { name: 'Fresh Client' }).fill('Fern')
  await figures(restored).fill('Fourth week')
  await button(restored, 'Run once').click()
  await poll(async () => {
    const { jobs } = await post({ action: 'inspect' })
    return jobs.length === 2 && jobs.every((job) => job.status === 'complete' && job.plan.preference === '')
  }, 'two completed reports without a preference')
  assert.equal(requests.length, 2)
  assert.doesNotMatch(JSON.stringify(requests), /EXCLUDED/)
  await button(restored, 'Close automations').click()
  await button(restored, 'Discard and close').click()
  await button(restored, 'Automations').click()
  await include(restored).check()
  assert.equal(await preference(restored).inputValue(), correction)
  assert.equal(await reopen(restored).count(), 0)
})
