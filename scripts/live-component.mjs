// Opt-in, one model turn. Use a disposable host and browser profile, the demo
// project, a fixed prompt, and the installed Default Codex account.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv.length !== 3 || process.argv[2] !== '--live') {
  console.log('Pass --live after building to spend one real Codex turn on a synthetic component trial.')
  process.exit(0)
}
const relay = relayServer('live-component', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
const prompt =
  'Build one JavaScript component under the main header for tracking focus time. Show the total as exactly "0 minutes" initially. A button named "Log focus" adds 15 minutes per click. Another button named "Clear" resets the total. Use local state. No other changes.'
let browser
try {
  const origin = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'a signed-in Codex account')
  browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(10000)
  let sent = false
  await page.route('**/api/workspace-design', (route) => {
    const body = route.request().postDataJSON()
    if (sent || body.request !== prompt || body.previous !== null) return route.abort()
    sent = true
    return route.continue()
  })
  await page.goto(origin)
  await page.locator('header h1').waitFor()
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('/ui ' + prompt)
  await search.press('Enter')
  await page.getByRole('checkbox', { name: /Review and repair/ }).uncheck()
  await button(page, 'Generate with Codex').click()
  const open = button(page, 'View workspace')
  await open.or(page.locator('.workspace-prompt [role=alert]')).first().waitFor({ timeout: 320000 })
  if (!(await open.isVisible()))
    throw new Error(await page.locator('.workspace-prompt [role=alert]').first().innerText())
  await open.click()
  const log = page.locator('.design-slot[data-location=workspace] .live-component')
  const verify = (n) => log.getByText(n + ' minutes', { exact: true }).waitFor()
  await verify(0)
  await button(log, 'Log focus').click()
  await verify(15)
  await button(log, 'Log focus').click()
  await verify(30)
  await button(page, 'Keep design').click()
  await page.reload()
  await verify(30)
  await button(log, 'Clear').click()
  await verify(0)
  console.log('One live turn. Generated code, two increments, persisted state and reset passed.')
} finally {
  await browser?.close()
  await relay.cleanup()
}
