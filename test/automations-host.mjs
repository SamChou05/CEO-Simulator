import assert from 'node:assert/strict'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { weeklyReport, offlineOutput, correction, fresh } from './helpers/weekly-report.mjs'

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

async function reviewHost(t) {
  const { root, requests } = await isolated(t, () =>
    JSON.stringify({ title: 'Report', output: offlineOutput }),
  )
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
