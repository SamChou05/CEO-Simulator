// Real installed Codex profile and disposable database. No injected API replies.
import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { button, poll } from '../test/helpers/loopback-host.mjs'
import { relayServer } from '../test/helpers/relay-server.mjs'

if (process.argv[2] !== '--live') {
  console.log('Pass --live to spend up to three Codex turns building and testing a complete frontend.')
  process.exit(0)
}
const relay = relayServer('live-frontend', { built: true })
relay.env.CODEX_BIN = process.env.CODEX_BIN || 'codex'
relay.env.CODEX_HOME = process.env.CODEX_HOME || join(homedir(), '.codex')
const browser = await chromium.launch()
try {
  const url = await relay.start()
  await poll(async () => {
    const s = await relay.state()
    return s.online && s.signedIn
  }, 'connected Codex')
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(12000)
  const errors = [],
    calls = [],
    turns = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (r) => {
    if (r.url() === url + '/api/component-api') calls.push(r.postDataJSON())
    if (r.url() === url + '/api/workspace-design') {
      turns.push(r.postDataJSON())
      console.log('Generation turn', turns.length)
    }
  })
  await page.goto(url)
  const click = (name, root = page) => button(root, name).click()
  await click('Switch workspace')
  await click('New workspace')
  await page.getByRole('textbox', { name: 'Workspace name' }).fill('Writing studio')
  await click('Create')
  await click('Full workspace')
  const request =
    'Replace the whole main workspace with a warm ivory and navy writing studio dashboard. Use React hooks to switch between the Dashboard and a Help page with buttons named Dashboard and Help. Help shows the heading How it works. On Dashboard, add a button named Log session that calls a new generated storage API to increment a persistent writing session count. Display its approved response in a separate text element as Sessions N, replacing N with the actual total. Handle denial. No other changes.'
  await page.getByRole('textbox', { name: 'Describe your workspace' }).fill(request)
  await click('Build preview')
  const alert = page.locator('.front-editor [role=alert]')
  const view = button(page, 'View preview')
  await alert.or(view).first().waitFor({ timeout: 930000 })
  if (await alert.isVisible()) throw Error(await alert.innerText())
  assert.ok(turns.length > 0 && turns.length <= 3)
  assert.ok(turns.every((t) => t.frontend === true && t.space.startsWith('custom-')))
  const canvas = page.locator('.front-canvas')
  await view.click()
  await click('Help', canvas)
  await canvas.getByText(/^how it works$/i).waitFor()
  await click('Dashboard', canvas)
  await click('Log session', canvas)
  const surface = page.getByRole('region', { name: 'Workspace frontend' })
  await surface
    .getByText(/Choose “Use this app” before running actions/)
    .first()
    .waitFor()
  assert.equal(calls.length, 0)
  await click('Use this app')
  const dialog = page.getByRole('dialog', { name: 'Allow component action?' })
  await click('Log session', canvas)
  await click('Deny', dialog)
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(calls.length, 0)
  async function log(n) {
    await click('Log session', canvas)
    await click('Allow once', dialog)
    await canvas.getByText('Sessions ' + n, { exact: true }).waitFor()
    assert.equal(calls.length, n)
    assert.equal(calls.at(-1).space, turns[0].space)
    assert.deepEqual(calls.at(-1).api.resources, ['store'])
  }
  await log(1)
  await relay.restart(page)
  await log(2)
  await click('Use built-in view')
  await canvas.waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [])
  console.log(
    'Passed live TSX generation, hook navigation, permission denial, SQLite tally after restart and built-in recovery.',
  )
} catch (error) {
  const page = browser.contexts()[0]?.pages()[0]
  const surface = page?.getByRole('region', { name: 'Workspace frontend' })
  if (surface && (await surface.count()))
    console.error(
      'Preview status:',
      await surface.getByRole('status').allTextContents(),
      await surface.getByRole('alert').allTextContents(),
    )
  throw error
} finally {
  await relay.cleanup(browser)
}
