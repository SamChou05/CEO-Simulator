// Production UI and Relay server. Any CLI traffic stays on scripted loopback.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { isolated } from './helpers/codex-loopback.mjs'
import { loginHost } from './helpers/login-host.mjs'
import { button, poll } from './helpers/loopback-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

const answer = 'Review the visitor list on Friday.'
const focused = (field) => field.evaluate((node) => node === document.activeElement)
const caret = (field) => field.evaluate((node) => [node.selectionStart, node.selectionEnd])

async function connectCli(t, relay, offline) {
  const { root, c, requests } = await isolated(t, () =>
    JSON.stringify({ kind: 'answer', text: answer, name: '', instructions: '', fields: [] }),
  )
  const stopped = once(c.proc, 'exit')
  c.close()
  await stopped
  relay.env.CODEX_HOME = root
  for (const key of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'OPENAI_BASE_URL'])
    relay.env[key] = process.env[key]
  // Only interrupt the disposable CLI spawned by this Relay host. Keep the
  // server, browser, and chat running through a real app-server disconnect.
  writeFileSync(
    relay.env.CODEX_BIN,
    `#!/usr/bin/env node
const { existsSync } = require('node:fs')
const child = require('node:child_process').spawn('codex', process.argv.slice(2), { stdio: 'inherit' })
process.on('SIGTERM', () => child.kill())
setInterval(() => {
  if (existsSync(${JSON.stringify(offline)})) child.kill()
}, 50).unref()
`,
    { mode: 0o700 },
  )
  return requests
}

async function fixture(t, { connected = false } = {}) {
  const relay = relayServer('today-connection', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const offline = join(relay.home, 'offline')
  const calls = connected ? await connectCli(t, relay, offline) : []
  const url = await relay.start()
  if (connected) await poll(async () => (await relay.state()).signedIn, 'loopback CLI connection')
  browser = await chromium.launch()
  return { ...(await todayPage(browser, url)), url, relay, offline, calls }
}

async function todayPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1024, height: 620 } })
  page.setDefaultTimeout(8000)
  const requests = []
  await page.route('**/*', (route) => {
    const request = route.request()
    if (!request.url().startsWith(url + '/')) return route.abort()
    if (request.url() === url + '/api/desks/routine-assist') requests.push(request.postDataJSON())
    return route.continue()
  })
  const message = page.getByRole('textbox', { name: 'Message Relay' })
  const connection = page.getByRole('dialog', { name: 'Codex connection', exact: true })
  return { page, message, requests, connection }
}

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 840, height: 560 },
]) {
  test('Back to chat accepts the next keystrokes after a setup at ' + viewport.width, async (t) => {
    const { page, url, message, requests } = await fixture(t)
    await page.setViewportSize(viewport)
    await page.goto(url + '/#start')
    const prompt = 'Plan the spring visit 🌷'
    await message.fill(prompt)
    await button(page, 'Writing routine').press('Enter')
    const description = page.getByRole('textbox', { name: 'Describe your routine' })
    const setup = 'Turn my visitor notes into a briefing'
    await description.fill(setup)
    const back = button(page, 'Back to chat')
    await back.press('Enter')
    // Type without refocusing the composer or waiting for a later frame.
    await page.keyboard.type(' on Friday')
    assert.equal(await message.inputValue(), prompt + ' on Friday')
    assert.ok(await focused(message))

    // The saved setup remains available on reload, but the return action is over.
    await page
      .locator('.relay-meta')
      .getByText(/Chats stay/)
      .waitFor()
    await page.reload()
    assert.equal(await message.inputValue(), prompt + ' on Friday')
    assert.equal(await focused(message), false)

    await button(page, 'Drafts').press('Enter')
    const search = page.getByRole('combobox', { name: 'Search drafts' })
    await search.fill('visitor notes')
    await search.press('Enter')
    assert.equal(await description.inputValue(), setup)
    await back.press('Enter')
    await page.keyboard.type(' at noon')
    assert.equal(await message.inputValue(), prompt + ' on Friday at noon')
    assert.deepEqual(requests, [])
  })
}

test('Today opens ready to type and keeps an offline message through Connection', async (t) => {
  const { page, url, message, requests, connection } = await fixture(t)
  await page.goto(url + '/#start')
  await message.waitFor()
  assert.ok(await focused(message))
  const prompt = 'List the launch risks for Friday’s review.'
  await page.keyboard.insertText(prompt)
  await page.keyboard.press('ArrowLeft')
  await button(page, 'Connection settings').press('Enter')
  await button(connection, 'Reconnect').waitFor()
  assert.ok(await focused(button(connection, 'Back to chat')))
  await button(connection, 'Reconnect').press('Enter')
  await connection.getByText(/Couldn’t reconnect/).waitFor()
  assert.ok(await focused(button(connection, 'Reconnect')))
  await page.keyboard.press('Escape')
  await connection.waitFor({ state: 'hidden' })
  assert.ok(await focused(message))
  assert.deepEqual(await caret(message), [prompt.length - 1, prompt.length - 1])
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [])
  await page.keyboard.press('Enter')
  const alert = page.getByRole('alert').filter({ hasText: 'Connect the Default Codex account' })
  await alert.waitFor()
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [] }])
  const open = button(alert, 'Connection settings')
  const rect = await open.boundingBox()
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= page.viewportSize().height)
  await open.press('Enter')
  await button(connection, 'Advanced settings').press('Enter')
  const settings = page.getByRole('dialog', { name: 'Settings' })
  await settings.getByText(/couldn’t find the Codex CLI/).waitFor()
  await button(settings, 'Reconnect').waitFor()
  await button(settings, 'Close settings').click()
  await button(page, 'Switch workspace').click()
  await button(page, 'Today').press('Enter')
  assert.equal(await message.inputValue(), prompt)
  assert.ok(await focused(button(page, 'Today')))
  assert.equal(requests.length, 1)

  // Reload with a saved draft. Only a deliberate new send may retry.
  await page
    .locator('.relay-meta')
    .getByText(/Chats stay/)
    .waitFor()
  await page.reload()
  assert.equal(await message.inputValue(), prompt)
  assert.equal(await focused(message), false)
  assert.equal(requests.length, 1)
  await button(page, 'Send message').click()
  await open.waitFor()
  assert.deepEqual(requests, [requests[0], requests[0]])
})

test('a missing profile stays selected until the user explicitly chooses another account', async (t) => {
  const { page, url, message, requests, connection, calls } = await fixture(t, { connected: true })
  await page.setViewportSize({ width: 840, height: 560 })
  await page.addInitScript(() => localStorage.setItem('relay:design-account:today', 'unavailable'))
  await page.goto(url + '/#start')
  const prompt = 'What are the next steps?'
  await message.fill(prompt)
  await button(page, 'Connection settings').waitFor()
  await message.press('Enter')
  const alert = page.getByRole('alert').filter({ hasText: 'Connect the selected Codex account' })
  await button(alert, 'Connection settings').waitFor()
  const account = page.getByRole('combobox', { name: 'Codex account' })
  assert.equal(await account.inputValue(), 'unavailable')
  await button(alert, 'Connection settings').click()
  await button(connection, 'Reconnect').waitFor()
  await button(connection, 'Back to chat').click()
  assert.equal(await account.inputValue(), 'unavailable')
  await account.selectOption('default')
  await alert.waitFor({ state: 'hidden' })
  assert.equal(await button(page, 'Connection settings').count(), 0)
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [], account: 'unavailable' }])
  assert.deepEqual(calls, [])
})

test('Today warns about a changed sign-in even with a healthy default account', async (t) => {
  const host = loginHost(t, 'today-login')
  const work = await host.boot()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const { page, message, requests, connection } = await todayPage(browser, host.url)
  await page.goto(host.url + '/#start')
  const account = page.getByRole('combobox', { name: 'Codex account' })
  await account.selectOption(work.id)
  const prompt = 'Review only with the original Work login.'
  await message.fill(prompt)
  host.login('replacement')
  await host.call('reconnect')
  const open = button(page, 'Connection settings')
  await open.filter({ hasText: 'Sign-in changed' }).waitFor()
  await open.press('Enter')
  await connection
    .getByRole('status')
    .getByText(/Sign-in changed/)
    .waitFor()
  await button(connection, 'Back to chat').press('Enter')
  assert.equal(await account.inputValue(), work.id)
  assert.equal(await message.inputValue(), prompt)
  assert.deepEqual(requests, [])
  assert.equal(host.trace(), '')
})

test('Today reconnects a lost CLI in place and retries only on a deliberate Send', async (t) => {
  const { page, url, message, requests, connection, relay, offline, calls } = await fixture(t, {
    connected: true,
  })
  await page.setViewportSize({ width: 840, height: 560 })
  await page.goto(url + '/#start')
  const prompt = 'Friday visit 🌷\nWhat should we review?'
  await message.fill(prompt)
  assert.equal(await button(page, 'Connection settings').count(), 0)
  writeFileSync(offline, '')
  await poll(async () => !(await relay.state()).online, 'CLI disconnect')
  await button(page, 'Connection settings').waitFor()
  assert.ok(await button(page, 'Send message').isEnabled())
  await message.press('Enter')
  const alert = page.getByRole('alert').filter({ hasText: 'Connect the Default Codex account' })
  const open = button(alert, 'Connection settings')
  await open.waitFor()
  assert.deepEqual(requests, [{ mode: 'chat', prompt, history: [] }])
  await message.press('End')
  await message.press('ArrowLeft')
  const selection = await caret(message)
  assert.deepEqual(selection, [prompt.length - 1, prompt.length - 1])
  await open.press('Enter')
  await connection.waitFor()
  rmSync(offline)
  await button(connection, 'Reconnect').press('Enter')
  await connection
    .getByRole('status')
    .getByText(/Ready to send/)
    .waitFor()
  assert.ok(await focused(button(connection, 'Back to chat')))
  await page.keyboard.press('Enter')
  await connection.waitFor({ state: 'hidden' })
  assert.ok(await focused(message))
  assert.deepEqual(await caret(message), selection)
  assert.equal(await message.inputValue(), prompt)
  assert.equal(await alert.count(), 0)
  assert.equal(await button(page, 'Connection settings').count(), 0)
  assert.equal(requests.length, 1)
  assert.deepEqual(calls, [])
  await page.keyboard.press('Enter')
  await page.getByRole('log').getByText(answer, { exact: true }).waitFor()
  assert.deepEqual(requests, [requests[0], requests[0]])
  assert.equal(calls.length, 1)
})

test('late Today startup respects keyboard navigation and unrelated failures have no connection advice', async (t) => {
  const { page, url, message } = await fixture(t)
  const ready = Promise.withResolvers()
  await page.route(url + '/api/desks', async (route) => {
    await ready.promise
    await route.continue()
  })
  await page.goto(url + '/#start')
  const tools = button(page, 'Workspace tools')
  try {
    await tools.focus()
  } finally {
    ready.resolve()
  }
  await message.waitFor()
  assert.ok(await focused(tools))
  await page.route(url + '/api/desks/routine-assist', (route) =>
    route.fulfill({ status: 400, json: { error: 'Shorten your message.' } }),
  )
  await message.fill('A synthetic validation failure')
  await message.press('Enter')
  await page.getByRole('alert').getByText('Shorten your message.').waitFor()
  assert.equal(await button(page, 'Connection settings').count(), 0)
})

test('switching accounts in a second window cannot redirect a pending Today message', async (t) => {
  const host = loginHost(t, 'today-account-windows', { confirmReadOnly: true })
  const work = await host.boot()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 840, height: 560 } })
  const first = await todayPage(context, host.url)
  const account = (page) => page.getByRole('combobox', { name: 'Codex account' })
  const prompt = 'Confirm the studio booking with my work profile.'
  await first.page.goto(host.url + '/#start')
  await account(first.page).selectOption(work.id)
  await first.message.fill(prompt)
  const other = await context.newPage()
  other.setDefaultTimeout(6000)
  await other.goto(host.url + '/#start')
  assert.equal(await account(other).inputValue(), work.id)
  await first.page.evaluate(() => {
    window.addEventListener('storage', function watch(event) {
      if (event.key !== 'relay:design-account:today') return
      window.removeEventListener('storage', watch)
      window.receivedProfileChange = true
    })
  })
  await account(other).selectOption('default')
  await first.page.waitForFunction(() => window.receivedProfileChange)
  await first.page.bringToFront()
  assert.equal(await first.message.inputValue(), prompt)
  await first.message.press('Enter')
  await poll(() => first.requests.length, 'sending the original message')
  assert.deepEqual(first.requests, [{ mode: 'chat', prompt, history: [], account: work.id }])
  await poll(() => host.trace().includes('original turn/start'), 'only the selected work profile started')
  await button(first.page, 'Stop response').click()
  await first.page.reload()
  assert.equal(await account(first.page).inputValue(), work.id)
  assert.equal(await account(other).inputValue(), 'default')
  const next = await context.newPage()
  await next.goto(host.url + '/#start')
  assert.equal(await account(next).inputValue(), 'default')
  assert.equal(first.requests.length, 1)
})

test('a full workspace request keeps its selected profile even without window storage', async (t) => {
  const host = loginHost(t, 'designer-account-windows', { confirmReadOnly: true })
  const work = await host.boot()
  const browser = await chromium.launch()
  t.after(() => browser.close())
  const context = await browser.newContext()
  context.setDefaultTimeout(6000)
  await context.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', {
      get() {
        throw new DOMException('Unavailable', 'SecurityError')
      },
    })
  })
  async function designer() {
    const page = await context.newPage()
    await page.goto(host.url)
    for (const name of ['Switch workspace', 'Operations', 'Build with Codex', 'Full workspace'])
      await button(page, name).click()
    const editor = page.getByRole('region', { name: 'Build a full workspace' })
    return { page, editor, account: editor.getByRole('combobox', { name: 'Codex account' }) }
  }
  const first = await designer()
  await first.account.selectOption(work.id)
  const prompt = 'Make a calendar for studio bookings.'
  const input = first.editor.getByRole('textbox', { name: 'Describe your workspace' })
  await input.fill(prompt)
  const peer = await designer()
  assert.equal(await peer.account.inputValue(), work.id)
  await first.page.evaluate(() => {
    window.addEventListener('storage', function watch(event) {
      if (event.key !== 'relay:design-account:operations') return
      window.removeEventListener('storage', watch)
      window.receivedProfileChange = true
    })
  })
  await peer.account.selectOption('default')
  await first.page.waitForFunction(() => window.receivedProfileChange)
  await first.page.bringToFront()
  const sent = first.page.waitForRequest(host.url + '/api/workspace-design')
  await input.press('Meta+Enter')
  const body = (await sent).postDataJSON()
  assert.equal(body.account, work.id)
  assert.equal(body.request, prompt)
  assert.equal(body.space, 'operations')
  await poll(() => host.trace().includes('original turn/start'), 'starting the design with Work')
  await button(first.editor, 'Stop').click()
})
