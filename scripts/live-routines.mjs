// Explicit opt-in. A disposable installation, synthetic inputs and two Default Codex requests.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live to run two Default Codex turns with synthetic data.')
  process.exit(0)
}
const relay = relayServer('live-routine', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'Default Codex')
  const calls = [],
    errors = []
  async function launch() {
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      viewport: { width: 1280, height: 850 },
    })
    const page = browser.pages()[0] ?? (await browser.newPage())
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('request', (r) => {
      if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON().mode)
    })
    await page.goto(url + '/#start')
    return page
  }
  let page = await launch()
  const click = (name) => button(page, name).click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  async function waitForResult(locator, scope) {
    const error = page.locator(scope).getByRole('alert')
    await locator.or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.first().innerText())
  }
  await click('Writing routine')
  await field('Describe your routine').fill(
    'I manage a community garden. Turn my notes into a short weekly bulletin for volunteers. Use exactly one input called Garden notes. Preserve the exact event code in the bulletin body.',
  )
  await click('Suggest a setup')
  await waitForResult(field('Workspace name'), '.routine-start')
  assert.equal(await field('Field 1').inputValue(), 'Garden notes')
  assert.equal((await relay.state()).customSpaces.length, 0)
  console.log('Reviewed a proposed garden bulletin workspace before creation.')
  await field('Workspace name').fill('Volunteer bulletin')
  const instructions = await field('Draft instructions').inputValue()
  await page.getByText('Saved on this device', { exact: true }).waitFor()
  await browser.close()
  await relay.stop()
  assert.equal(await relay.start(), url)
  page = await launch()
  await click('Routine setup · Volunteer bulletin')
  assert.equal(await field('Draft instructions').inputValue(), instructions)
  assert.equal(await field('Field 1').inputValue(), 'Garden notes')
  assert.deepEqual(calls, ['plan'])
  assert.equal((await relay.state()).customSpaces.length, 0)
  console.log('Recovered the edited setup after a full browser and host restart without resending it.')
  await click('Create workspace')
  await field('Garden notes').fill('Bring gloves on Saturday. Event code GARDEN-572.')
  await click('Draft with Codex')
  await waitForResult(button(page, 'Use draft'), '.routine-workbench')
  assert.equal(await field('Output').inputValue(), '')
  await click('Use draft')
  assert.match(await field('Output').inputValue(), /GARDEN-572/)
  await field('Entry title').fill('First bulletin')
  await click('Save entry')
  await button(page, 'Open First bulletin').waitFor()
  await click('Clear for next')
  await relay.restart(page)
  await click('Open First bulletin')
  assert.match(await field('Output').inputValue(), /GARDEN-572/)
  assert.deepEqual(calls, ['plan', 'draft'])
  assert.deepEqual(errors, [])
  console.log('Reviewed, saved and reopened a draft with the supplied event code after restart.')
} finally {
  await relay.cleanup(browser)
}
