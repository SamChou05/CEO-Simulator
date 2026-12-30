import assert from 'node:assert/strict'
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

test('two windows can approve a reopened review only once and keep the competing edits', async (t) => {
  const { root, requests } = await isolated(t, () =>
    JSON.stringify({ title: 'Report', output: offlineOutput }),
  )
  const relay = relayServer('competing-reviews', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  Object.assign(relay.env, { CODEX_BIN: 'codex', CODEX_HOME: root })
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  const url = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'loopback account')
  browser = await chromium.launch()
  const context = await browser.newContext()
  context.setDefaultTimeout(9500)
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
