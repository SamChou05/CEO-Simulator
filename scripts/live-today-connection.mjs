// One real Codex turn with a disposable host, browser and synthetic prompt.
// Only the disposable host starts without a CLI. Leave the user's sign-in alone.
import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Build Relay and pass --live for one synthetic message to Default Codex after reconnecting.')
  process.exit(0)
}

const relay = relayServer('today-reconnect', { built: true, provider: 'trial-cli' })
relay.env.TRIAL_CODEX = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
let browser
try {
  const url = await relay.start()
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 840, height: 560 } })
  const errors = []
  const requests = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.url() === url + '/api/desks/routine-assist') requests.push(request.postDataJSON())
  })
  await page.goto(url + '/#start')
  const field = page.getByRole('textbox', { name: 'Message Relay' })
  const prompt =
    'Of 52 booths for the Spring Fair, 18 are booked. In one sentence, name the event and give the number of booths still available in digits.'
  await field.fill(prompt)
  await field.evaluate((el) => el.setSelectionRange(3, 5, 'backward'))
  const status = button(page, 'Connection settings')
  await status.waitFor()
  assert.equal((await relay.state()).online, false)
  await status.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Codex connection' })
  await dialog.getByText(/couldn’t find the Codex CLI/).waitFor()
  await writeFile(relay.env.CODEX_BIN, '#!/bin/sh\nexec "$TRIAL_CODEX" "$@"\n', { mode: 0o700 })
  await button(dialog, 'Reconnect').press('Enter')
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn && !s.accountChanged
  }, 'Default Codex sign-in')
  await dialog.getByText(/Ready to send/).waitFor()
  await button(dialog, 'Back to chat').press('Enter')
  assert.equal(await field.inputValue(), prompt)
  assert.deepEqual(
    await field.evaluate((el) => [
      el === document.activeElement,
      el.selectionStart,
      el.selectionEnd,
      el.selectionDirection,
    ]),
    [true, 3, 5, 'backward'],
  )
  assert.deepEqual(requests, [])
  await field.press('Enter')
  const log = page.getByRole('log')
  await log
    .getByText(/\b34\b/)
    .first()
    .waitFor({ timeout: 120000 })
  assert.equal(await field.inputValue(), '')
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [] }])
  await page.reload()
  await log
    .getByText(/\b34\b/)
    .first()
    .waitFor()
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
  console.log(
    'Default Codex reconnected in Today. Selection survived, one deliberate send returned the correct balance and the answer survived reload.',
  )
} finally {
  await relay.cleanup(browser)
}
