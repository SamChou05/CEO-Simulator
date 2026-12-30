// Production browser and Relay host with a disposable repository, SQLite
// and an isolated installed Codex CLI pointed at scripted loopback responses.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from 'playwright'
import { isolated } from './codex-loopback.mjs'
import { relayServer } from './relay-server.mjs'
import { temporaryRepository } from '../temporary-repository.mjs'

export const button = (root, name) => root.getByRole('button', { name, exact: true })

export async function poll(fn, reason) {
  const until = Date.now() + 10000
  do {
    const value = await fn()
    if (value) return value
    await wait(50)
  } while (Date.now() < until)
  assert.fail('Timed out waiting for ' + reason)
}

export async function loopbackHost(t, name, respond, pageOptions = {}, prepareHost) {
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const relay = relayServer(name, { built: true })
  t.after(() => relay.cleanup())
  const cwd = temporaryRepository(t)
  const { root, c, requests } = await isolated(t, respond)
  // Hand the isolated profile to Relay only after the initial CLI has exited.
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  Object.assign(relay.env, {
    CODEX_BIN: 'codex',
    CODEX_HOME: root,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1',
  })
  prepareHost?.(relay)
  const url = await relay.start()
  await poll(async () => {
    const state = await relay.state()
    return state.online && state.signedIn
  }, 'the loopback CLI connection')

  const desktop = { width: 1440, height: 900 }
  const context = await browser.newContext({ viewport: desktop, ...pageOptions })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  const errors = []
  const actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    if (req.url() === url + '/api/action') actions.push(req.postDataJSON())
  })
  const current = async () => (await relay.state()).projects.find((p) => p.cwd === cwd)
  const dialog = page.getByRole('dialog')
  const map = page.locator('.team-map')
  const click = (name) => button(dialog, name).click()
  await page.goto(url)
  await page.locator('.side-bottom').getByText('Open repository').click()
  await dialog.getByPlaceholder('~/Projects/my-app').fill(cwd)
  await click('Open repository')
  const shortcut = button(page, 'Preview Build and review trio')
  await button(page, 'More actions').waitFor()
  return { relay, c, requests, desktop, page, errors, actions, current, dialog, map, click, shortcut }
}
