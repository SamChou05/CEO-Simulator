// One opt-in Default Codex turn in a disposable Relay host and Chromium profile.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live for one synthetic report using Default Codex after reconnecting.')
  process.exit(0)
}

const fields = ['Client and project', 'Progress this week', 'Decisions needed', 'Next steps']
const inputs = [
  'Juniper Print',
  'This week 86 proofs approved.\nLast week 71 proofs approved.',
  'No decision needed.',
  'Deliver the final proofs on Friday.',
]
const instructions = 'Write a short client update. Include both proof counts in digits and the delivery day.'
const plan = { instructions, inputs, preference: '', account: '' }
const expected = { routine: { name: 'Routine report', fields, instructions }, inputs }
const relay = relayServer('automation-reconnect', { built: true, provider: 'trial-cli.cjs' })
relay.env.TRIAL_CODEX = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  // The wrapper owns exactly one child. Never signal a PID read from disk.
  // Only the deliberate approval may forward one exact synthetic turn.
  await writeFile(
    relay.env.CODEX_BIN,
    `#!/usr/bin/env node
const fs = require('node:fs')
const cli = require('node:child_process').spawn(process.env.TRIAL_CODEX, process.argv.slice(2), {
  stdio: ['pipe', 'inherit', 'inherit'],
})
const stop = () => cli.kill()
cli.on('error', () => process.exit(1))
cli.on('exit', () => process.exit())
cli.stdin.on('error', stop)
process.once('SIGTERM', stop)
setInterval(() => {
  const flag = __dirname + '/interrupt'
  if (!fs.existsSync(flag)) return
  fs.unlinkSync(flag)
  stop()
}, 50)
require('node:readline').createInterface({ input: process.stdin }).on('close', stop).on('line', line => {
  const { method, params } = JSON.parse(line)
  if (line.includes('EXCLUDED')) return stop()
  if (method === 'turn/start') {
    const turns = __dirname + '/turns'
    fs.appendFileSync(turns, '1')
    if (!fs.existsSync(__dirname + '/approved') || fs.statSync(turns).size !== 1 ||
        params.input.length !== 1 || !require('node:util').isDeepStrictEqual(
          JSON.parse(params.input[0].text), ${JSON.stringify(expected)}
        )) return stop()
  }
  cli.stdin.write(line + '\\n')
})
`,
    { mode: 0o700 },
  )
  const url = await relay.start()
  const ready = () =>
    poll(async () => {
      const s = await relay.state()
      if (s.accountChanged || s.loginReview || s.loginReviewError || s.defaultHomeChanged)
        throw Error('Default Codex needs a login review. Trial stopped.')
      return s.online && s.signedIn
    }, 'Default Codex sign-in')
  await ready()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  page.setDefaultTimeout(15000)
  const endpoint = url + '/api/desks/automations'
  const errors = []
  const writes = []
  let approve = false
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const target = new URL(request.url())
    if (target.origin !== url || target.pathname.endsWith('-assist')) {
      errors.push('Unexpected request')
      return route.abort()
    }
    if (request.url() === endpoint) {
      const body = request.postDataJSON()
      if (body.action !== 'inspect') {
        writes.push(body.action)
        if (
          !approve ||
          writes.length !== 1 ||
          body.action !== 'once' ||
          body.dueAt !== null ||
          body.space !== space ||
          !isDeepStrictEqual(body.plan, plan) ||
          JSON.stringify(body).includes('EXCLUDED')
        )
          return route.abort()
        await writeFile(join(relay.home, 'approved'), '', { flag: 'wx' })
      }
    }
    return route.continue()
  })
  await page.goto(url + '/#start')
  await button(page, 'Writing routine').click()
  await page.getByRole('button', { name: /^Client update/ }).click()
  await button(page, 'Create workspace').click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const privateTitle = 'EXCLUDED other client'
  await field('Entry title').fill(privateTitle)
  await field('Output').fill('EXCLUDED unrelated hotel estimate.')
  const [{ id: space }] = (await relay.state()).customSpaces
  async function jobs() {
    const response = await page.request.post(endpoint, {
      headers: { Origin: url },
      data: { space, action: 'inspect' },
    })
    assert.ok(response.ok())
    return (await response.json()).result.jobs
  }
  await button(page, 'Automations').click()
  const panel = page.getByRole('dialog', { name: 'Automations' })
  const run = button(panel, 'Run once')
  const schedule = button(panel, 'Approve weekly schedule')
  const due = panel.getByLabel('Next run', { exact: true })
  const draft = field('Reusable instructions')
  await draft.fill(instructions)
  for (const [i, name] of fields.entries()) await field('Fresh ' + name).fill(inputs[i])
  await due.fill('2099-02-09T10:00')
  const date = await due.inputValue()
  async function checkReview(enabled) {
    assert.equal(await draft.inputValue(), instructions)
    for (const [i, name] of fields.entries())
      assert.equal(await field('Fresh ' + name).inputValue(), inputs[i])
    assert.equal(await due.inputValue(), date)
    assert.equal(await run.isEnabled(), enabled)
    assert.equal(await schedule.isEnabled(), enabled)
    assert.deepEqual(writes, [])
    assert.deepEqual(await jobs(), [])
  }
  await checkReview(true)
  await writeFile(join(relay.home, 'interrupt'), '')
  const reconnect = button(panel, 'Reconnect Codex')
  await reconnect.waitFor()
  assert.equal((await relay.state()).online, false)
  await checkReview(false)
  await reconnect.click()
  await ready()
  await run.and(page.locator(':enabled')).waitFor()
  await checkReview(true)

  await due.fill('')
  await ready()
  approve = true
  const [response] = await Promise.all([
    page.waitForResponse((r) => r.url() === endpoint && r.request().postDataJSON().action === 'once'),
    run.click(),
  ])
  approve = false
  assert.equal(response.status(), 200)
  const status = panel.locator('.automation-status')
  await status.filter({ hasText: /Complete|Failed/ }).waitFor({ timeout: 300000 })
  assert.equal(await status.innerText(), 'Complete')
  const [job] = await jobs()
  assert.equal(job.id, response.request().postDataJSON().id)
  assert.equal(job.dueAt, null)
  assert.deepEqual(job.plan.inputs, [])
  assert.equal(job.runs.length, 1)
  const [report] = job.runs
  assert.equal(report.status, 'complete')
  assert.match(report.output, /\b86\b/)
  assert.match(report.output, /\b71\b/)
  assert.doesNotMatch(JSON.stringify(job), /EXCLUDED/)
  await panel.locator('.automation-runs summary').click()
  await button(panel, 'Open as draft').click()
  const output = field('Output')
  assert.equal(await output.inputValue(), report.output)
  await output.fill(report.output + '\nChecked.')
  assert.equal(await output.inputValue(), report.output + '\nChecked.')
  await button(page, 'Review draft: ' + privateTitle).waitFor()
  assert.deepEqual(await jobs(), [job])
  assert.deepEqual(writes, ['once'])
  assert.equal(await readFile(join(relay.home, 'turns'), 'utf8'), '1')
  assert.deepEqual(errors, [])
  console.log(
    'Automations kept all edits through reconnect. One deliberate run returned both figures in an editable report.',
  )
} finally {
  await relay.cleanup(browser)
}
