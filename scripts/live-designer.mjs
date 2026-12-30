// Synthetic request, disposable persistent profile, real Codex generation.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Pass --live to use up to three Codex turns building a volunteer shift planner.')
  process.exit(0)
}
const relay = relayServer('live-designer', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
const requests = [],
  errors = []
const request =
  'Make a small volunteer shift planner in teal and ivory. Include exactly one controlled text input labelled Volunteer and a button labelled Add shift with an onClick handler, outside of a form. No other inputs or required fields. Clicking Add shift shows the typed volunteer name in a list as its own text element. Use only local state. No APIs.'
const followUp = 'Unsent request 728. Add a printable view.'
async function launch() {
  const url = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'connected Codex')
  browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
    viewport: { width: 1280, height: 830 },
  })
  const page = browser.pages()[0] ?? (await browser.newPage())
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url() === url + '/api/workspace-design') requests.push(r.postDataJSON())
    if (r.url() === url + '/api/component-api') errors.push('Unexpected API call')
  })
  await page.goto(url + '/#start')
  return page
}
try {
  let page = await launch()
  const click = (name) => button(page, name).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  const saved = () =>
    page
      .getByRole('region', { name: 'Saved designer drafts' })
      .getByText('Saved on this device', { exact: true })
      .waitFor()
  async function restart() {
    await browser.close()
    await relay.stop()
    page = await launch()
    await click('Volunteer rota')
  }
  await click('Custom app')
  await field('App name').fill('Volunteer rota')
  await field('Describe your app').fill('Plan volunteer shifts')
  await click('Continue to designer')
  await field('Describe your workspace').fill(request)
  await saved()
  await restart()
  await click('Reopen request')
  assert.equal(await field('Describe your workspace').inputValue(), request)
  assert.equal(requests.length, 0)
  console.log('Recovered the edited planner request without sending it.')
  await click('Build preview')
  const alert = page.locator('.front-editor [role=alert]')
  await alert.or(button(page, 'View preview')).first().waitFor({ timeout: 930000 })
  if (await alert.isVisible()) throw Error(await alert.innerText())
  assert.equal(requests[0].request, request)
  assert.ok(requests.length >= 1 && requests.length <= 3)
  const count = requests.length
  await field('Describe your workspace').fill(followUp)
  await saved()
  await restart()
  await click('Open design draft')
  await button(page, 'Resume design draft').waitFor()
  assert.equal(await page.locator('.front-canvas').count(), 0)
  await click('Resume design draft')
  await button(page, 'View preview').waitFor()
  await click('Reopen request')
  assert.equal(await field('Describe your workspace').inputValue(), followUp)
  await click('View preview')
  const canvas = page.locator('.front-canvas')
  await canvas.getByRole('textbox').first().fill('Garden team 572')
  await button(canvas, 'Add shift').click()
  try {
    await canvas.getByText('Garden team 572', { exact: true }).first().waitFor()
  } catch (error) {
    console.error(
      'Recovered planner after Add shift',
      await page.locator('.front-surface [role=alert]').allTextContents(),
      await canvas
        .locator('*:not(style)')
        .allTextContents()
        .then((rows) => rows.join(' ').slice(0, 500)),
    )
    throw error
  }
  assert.equal(requests.length, count)
  assert.deepEqual(errors, [])
  console.log('Recovered a working preview and its unsent follow-up after quitting. Generation turns:', count)
} finally {
  await relay.cleanup(browser)
}
