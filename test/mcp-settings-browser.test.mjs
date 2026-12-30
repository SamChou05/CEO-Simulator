import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { integrationService } from '../server/integrations/service.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Integrations from './src/integrations/Integrations'
      window.changes = 0
      window.messages = []
      window.addEventListener('relay-integrations-changed', () => window.changes++)
      window.channel = new BroadcastChannel('relay-integrations')
      window.channel.onmessage = event => window.messages.push(event.data)
      function Harness() {
        const [space, choose] = useState('today')
        window.choose = choose
        return space ? <Integrations space={space} close={() => choose('')} /> : null
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    `,
    loader: 'tsx',
    resolveDir: root,
  },
  bundle: true,
  jsx: 'automatic',
  outdir: 'mcp-settings',
  write: false,
})

const origin = 'https://relay.invalid'
const signIn = 'https://mcp.linear.app/authorize?state=fixture'
const endpoint = 'https://docs.example.com/mcp'
const button = (scope, name) => scope.getByRole('button', { name, exact: true })
const tool = (name, readOnlyHint = true) => ({
  name,
  description: 'Look up a record. ' + 'x'.repeat(180),
  inputSchema: { type: 'object' },
  annotations: { readOnlyHint },
})

// The settings component and service are real. Discovery, sign-in and all HTTP are offline.
async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the integrations settings checks')
    return
  }
  const db = new DatabaseSync(':memory:')
  const errors = []
  const requests = []
  const auth = { url: signIn }
  const create = () =>
    integrationService(db, {
      open: async (url) => ({
        list: async () =>
          url === 'https://learn.microsoft.com/api/mcp'
            ? [
                tool('microsoft_docs_search'),
                tool('microsoft_code_sample_search'),
                tool('microsoft_docs_fetch'),
              ]
            : [tool('search'), tool('get'), tool('edit', false)],
      }),
      authorize: async () => {
        const flow = Promise.withResolvers()
        auth.approve = () => flow.resolve('sampleAccess')
        return { url: auth.url, result: flow.promise, cancel: () => flow.reject() }
      },
    })
  let service = create()
  t.after(async () => {
    await browser.close()
    db.close()
    assert.deepEqual(errors, [])
  })
  const context = await browser.newContext({ offline: true, viewport: { width: 1040, height: 720 } })
  await context.route('**/*', async (route) => {
    const request = route.request()
    if (request.url() === origin + '/') {
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    }
    if (request.url() !== origin + '/api/desks/integrations' || request.method() !== 'POST') {
      errors.push('Unexpected request')
      return route.abort()
    }
    const body = request.postDataJSON()
    requests.push(body)
    if (body.token === 'rejectedSample') return route.fulfill({ status: 401, json: { error: body.token } })
    try {
      return route.fulfill({ json: { result: await service.request(body) } })
    } catch (error) {
      if (!error.status) errors.push(error.message)
      return route.fulfill({ status: error.status ?? 500, json: { error: error.message } })
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => {
    if (/rejectedSample|acceptedSample|sampleAccess/.test(message.text())) errors.push('Secret logged')
  })
  await page.goto(origin)
  await page.addStyleTag({ content: outputFiles.find((file) => file.path.endsWith('.css')).text })
  await page.addScriptTag({ content: outputFiles.find((file) => file.path.endsWith('.js')).text })
  const dialog = page.getByRole('dialog', { name: 'Integrations' })
  const click = (name) => button(dialog, name).click()
  await button(dialog, 'Add MCP server').waitFor()
  assert.deepEqual(requests, [{ space: 'today', action: 'list' }])
  return {
    page,
    dialog,
    click,
    requests,
    auth,
    external: (body) => service.request({ space: 'today', ...body }),
    restart: async () => {
      service = create()
      await click('Reload integrations')
      await dialog.getByText('Disconnected', { exact: true }).waitFor()
    },
  }
}

async function fits(dialog) {
  assert.equal(
    await dialog.evaluate((box) => {
      const rect = box.getBoundingClientRect()
      return (
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        [box, box.querySelector('.mcp-body')].every((el) => el.scrollWidth <= el.clientWidth)
      )
    }),
    true,
  )
}

test('custom HTTPS connection clears secrets, reconnects after restart and stays workspace scoped', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, dialog, click, requests, restart } = ui
  await page.setViewportSize({ width: 360, height: 300 })
  await click('Add MCP server')
  await fits(dialog)
  const name = dialog.getByLabel('Server name')
  const url = dialog.getByLabel('Server URL')
  const token = dialog.getByLabel('Bearer token')
  assert.equal(await name.evaluate((el) => document.activeElement === el), true)
  assert.equal(await token.getAttribute('type'), 'password')
  assert.match(await dialog.innerText(), /self-declare/)
  await name.fill('Manual')
  await url.fill('http://docs.example.com/mcp')
  await token.fill('rejectedSample')
  await click('Connect server')
  await dialog.getByRole('alert').waitFor()
  assert.equal(requests.length, 1)
  assert.equal(await token.inputValue(), '')
  const address = endpoint + '/' + 'path'.repeat(100)
  await url.fill(address)
  await token.fill('rejectedSample')
  await click('Connect server')
  await dialog.getByText(/Could not confirm/).waitFor()
  assert.equal(await token.inputValue(), '')
  assert.doesNotMatch(await dialog.innerText(), /rejectedSample/)
  await token.fill('acceptedSample')
  await click('Connect server')
  await dialog.getByText('0 of 2 read tools allowed').waitFor()
  assert.deepEqual(requests.at(-1), {
    space: 'today',
    action: 'connect',
    name: 'Manual',
    url: address,
    token: 'acceptedSample',
  })
  await fits(dialog)
  await click('Permissions')
  await fits(dialog)
  assert.equal(await dialog.getByRole('checkbox').count(), 2)
  await page.keyboard.press('Escape')
  assert.equal(await button(dialog, 'Permissions').evaluate((el) => el === document.activeElement), true)
  await restart()
  await click('Reconnect')
  assert.equal(await name.inputValue(), 'Manual')
  assert.equal(await url.inputValue(), address)
  assert.equal(await token.inputValue(), '')
  await click('Connect server')
  await dialog.getByText('0 of 2 read tools allowed').waitFor()
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'connect', name: 'Manual', url: address })
  await click('Add MCP server')
  await token.fill('acceptedSample')
  await page.evaluate(() => window.choose('coding'))
  await dialog.getByText(/No servers connected/).waitFor()
  assert.deepEqual(requests.at(-1), { space: 'coding', action: 'list' })
  assert.doesNotMatch(await dialog.innerText(), /Manual/)
  await click('Add MCP server')
  assert.equal(await token.inputValue(), '')
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, document.body.innerHTML])),
    /acceptedSample|rejectedSample/,
  )
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
})

test('Microsoft Learn needs no token, changes require current revisions and notify open panes', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, dialog, click, requests } = ui
  await click('Connect Microsoft Learn')
  await dialog.getByText('0 of 2 read tools allowed').waitFor()
  assert.deepEqual(requests.at(-1), {
    space: 'today',
    action: 'connect',
    name: 'Microsoft Learn',
    url: 'https://learn.microsoft.com/api/mcp',
  })
  assert.equal(await button(dialog, 'Connect Microsoft Learn').count(), 0)
  assert.match(await dialog.getByRole('status').innerText(), /Open tab → Connected app → Read from app/)
  await click('Permissions')
  assert.equal(await button(dialog, 'Save permissions').isDisabled(), true)
  const search = dialog.getByRole('checkbox', { name: 'microsoft_docs_search' })
  await search.check()
  assert.equal(requests.length, 2)
  await click('Save permissions')
  await dialog.getByText('1 of 2 read tools allowed').waitFor()
  const { id } = requests.at(-1)
  assert.deepEqual(requests.at(-1), {
    space: 'today',
    action: 'permissions',
    id,
    revision: 1,
    enabled: ['microsoft_docs_search'],
  })
  await click('Permissions')
  assert.equal(await search.isChecked(), true)
  await click('Cancel')
  await click('Refresh tools')
  await dialog.getByText(/clears all approvals/).waitFor()
  assert.equal(requests.length, 3)
  await click('Confirm refresh')
  await dialog.getByText('0 of 2 read tools allowed').waitFor()
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'refresh', id, revision: 2 })
  await click('Disconnect')
  await click('Cancel')
  assert.equal(requests.length, 4)
  await click('Disconnect')
  await click('Confirm disconnect')
  await dialog.getByText(/No servers connected/).waitFor()
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'disconnect', id, revision: 3 })
  await page.waitForFunction(() => window.messages.length === 4)
  assert.equal(await page.evaluate(() => window.changes), 4)
  assert.deepEqual(await page.evaluate(() => window.messages), Array(4).fill('changed'))
})

test('Linear opens only its pinned sign-in link, polls, and cancels unfinished sign-ins', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, dialog, click, requests, auth, restart } = ui
  auth.url = 'https://mcp.linear.app.example.org/authorize'
  await click('Connect Linear')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await dialog.getByRole('link').count(), 0)
  auth.url = signIn
  await click('Connect Linear')
  const link = dialog.getByRole('link', { name: 'Open Linear' })
  await link.waitFor()
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'authorize' })
  assert.equal(await link.getAttribute('href'), signIn)
  assert.equal(await link.getAttribute('target'), '_blank')
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer')
  assert.equal(await dialog.getByLabel('Sign-in link').inputValue(), signIn)
  await page.waitForResponse((res) => res.request().postDataJSON()?.action === 'poll')
  const { id } = requests.at(-1)
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'poll', id })
  auth.approve()
  await dialog.getByRole('article', { name: 'Linear' }).waitFor()
  assert.deepEqual(requests.at(-1), { space: 'today', action: 'poll', id })
  assert.equal(await page.evaluate(() => window.changes), 1)
  await restart()
  await click('Reconnect')
  await link.waitFor()
  await page.keyboard.press('Escape')
  await button(dialog, 'Reconnect').waitFor()
  await page.evaluate(() => {
    window.webkit = { messageHandlers: { saveDraft: {} } }
    document.execCommand = () => false
  })
  await click('Reconnect')
  await click('Copy sign-in link')
  await dialog.getByText(/Press Command-C/).waitFor()
  assert.equal(await link.count(), 0)
  assert.equal(requests.at(-2).action, 'cancel')
  await page.evaluate(() => window.choose('content'))
  await dialog.getByText(/No servers connected/).waitFor()
  assert.equal(requests.filter((req) => req.action === 'cancel' && req.space === 'today').length, 3)
  assert.equal(await link.count(), 0)
  assert.equal(await page.evaluate(() => window.changes), 1)
})

test('a stale permission form cannot grant access after another window changes the server', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, dialog, click, external } = ui
  await click('Connect Microsoft Learn')
  await click('Permissions')
  await dialog.getByRole('checkbox', { name: 'microsoft_docs_search' }).check()
  const {
    connections: [{ id, revision }],
  } = await external({ action: 'list' })
  await external({ action: 'disconnect', id, revision })
  await click('Save permissions')
  await dialog.getByRole('alert').waitFor()
  assert.equal(await page.evaluate(() => window.changes), 1)
  await click('Reload integrations')
  await dialog.getByText(/No servers connected/).waitFor()
  assert.equal(await dialog.getByRole('checkbox').count(), 0)
})
