// Disposable Relay workspace. Only the synthetic conversation goes to Default Codex.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Pass --live after building Relay for two Default Codex turns on synthetic work.')
  process.exit(0)
}
const relay = relayServer('live-relay-chat', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'Default Codex')
  browser = await chromium.launch()
  const page = await browser.newPage()
  const errors = [],
    calls = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url().endsWith('/api/desks/routine-assist')) calls.push(r.postDataJSON())
  })
  await page.goto(url + '/#start')
  const log = page.getByRole('log')
  const ask = async (prompt) => {
    await page.getByRole('textbox', { name: 'Message Relay' }).fill(prompt)
    await button(page, 'Send message').click()
    const error = page.locator('.relay-chat [role=alert]')
    await button(page, 'Send message').or(error).first().waitFor({ timeout: 310000 })
    if (await error.count()) throw Error(await error.first().innerText())
  }
  await ask(
    'Draft one short paragraph for our museum volunteers using these notes. Saturday tour moves to 2 pm. Meet at the side gate. Include the exact reference MUSEUM-154. Do not send it.',
  )
  assert.match(await log.locator('.rd-md').innerText(), /MUSEUM-154/)
  console.log('The first reply retained the synthetic tour code.')
  await ask(
    'Turn that into a reusable weekly writing routine for future tours. Use exactly one field named Tour notes. Keep the specific reference out of the template.',
  )
  assert.equal(calls.length, 2)
  assert.deepEqual(
    calls.map((c) => [c.mode, c.history.length]),
    [
      ['chat', 0],
      ['chat', 1],
    ],
  )
  await button(page, 'Review routine').click()
  const field = (name) => page.getByRole('textbox', { name, exact: true })
  assert.equal(await field('Field 1').inputValue(), 'Tour notes')
  assert.equal(await field('Field 2').count(), 0)
  assert.doesNotMatch(await page.locator('.routine-start textarea').inputValue(), /MUSEUM-154/)
  assert.equal((await relay.state()).customSpaces.length, 0)
  await button(page, 'Create workspace').click()
  await field('Tour notes').waitFor()
  await relay.restart(page)
  await field('Tour notes').waitFor()
  await button(page, 'Today').click()
  await log.getByRole('button', { name: 'Review routine' }).waitFor()
  assert.equal(calls.length, 2)
  assert.deepEqual(errors, [])
  console.log(
    'Reviewed the follow-up, created a routine, then reopened both the routine and conversation after restart.',
  )
} finally {
  await relay.cleanup(browser)
}
