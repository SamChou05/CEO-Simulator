import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('changed sign-in holds only the matching account across Overview, settings and thread', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const project = makeProject('Release', '/fixture', 'main')
  const primary = { id: 'default', name: 'Personal', provider: 'codex', online: true, signedIn: true }
  const work = { ...primary, id: 'work', name: 'Studio' }
  project.workers = [work, primary].map(({ id }, skin) => ({
    id,
    accountId: id,
    name: skin ? 'Ada' : 'Bea',
    role: 'Engineer',
    skin,
    chat: [{ role: 'agent', id: 'one', text: 'Prior reply', at: 1 }],
  }))
  project.tasks = project.workers.map(({ id }, i) => ({
    id: 't' + i,
    worker: id,
    status: 'queued',
    title: i ? 'Personal assignment' : 'Studio assignment',
    at: 2,
    deps: [],
  }))
  const state = { projects: [project], accounts: [primary, work], online: true, signedIn: true }
  await page.route('**/*', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (req.method() !== 'GET') errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (data) => fn({ data: JSON.stringify(data) })
        window.publish(initial)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const publish = () => page.evaluate((data) => window.publish(data), state)
  const waiting = page.getByRole('region', { name: 'Work to check' })
  const help = 'Restore the original sign-in. Use Settings → Connection to reconnect or review it.'
  const panel = page.getByRole('dialog')
  const recovery = panel.getByRole('region', { name: 'Affected agents' })
  await page.getByText('Studio assignment', { exact: true }).first().waitFor()
  assert.equal(await waiting.count(), 0)
  work.accountChanged = true
  work.signedIn = false
  await publish()
  await waiting.getByText(help, { exact: true }).waitFor()
  assert.match(await waiting.innerText(), /Sign-in changed.*Studio assignment/s)
  assert.doesNotMatch(await waiting.innerText(), /Personal assignment/)
  await waiting.getByRole('button', { name: 'Connection settings' }).press('Enter')
  await recovery.getByText(help, { exact: true }).waitFor()
  assert.match(await recovery.innerText(), /Studio · Sign-in changed.*Bea.*1 queued/s)
  assert.doesNotMatch(await panel.innerText(), /codex login|Signed out|Offline/)
  assert.ok(await panel.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await recovery.getByRole('button', { name: /Open thread for Bea/ }).press('Enter')
  await panel.getByText('Prior reply', { exact: true }).waitFor()
  assert.ok((await panel.innerText()).includes(help))
  assert.match(await panel.locator('.rd-checkout-account').innerText(), /Studio.*Sign-in changed/s)
  const input = panel.getByRole('textbox', { name: 'Message Bea' })
  await input.fill('Keep this draft')
  state.accounts.reverse()
  work.signedIn = true
  work.name = 'Studio changed'
  await publish()
  await panel.locator('.rd-checkout-account').getByText(work.name, { exact: true }).waitFor()
  await panel.getByText('Sign-in changed', { exact: true }).first().waitFor()
  delete work.accountChanged
  await publish()
  await panel.getByText(help, { exact: true }).waitFor({ state: 'hidden' })
  assert.equal(await input.inputValue(), 'Keep this draft')
  assert.doesNotMatch(await panel.innerText(), /Sign-in changed/)
  await page.keyboard.press('Escape')
  await recovery.waitFor({ state: 'hidden' })
  await panel.getByRole('button', { name: 'Close settings' }).click()
  await panel.waitFor({ state: 'hidden' })
  await waiting.waitFor({ state: 'hidden' })

  // Legacy hosts describe Default only. A missing secondary stays unavailable.
  delete state.accounts
  delete state.signedIn
  state.accountChanged = true
  state.online = false
  await publish()
  await waiting.getByText(help, { exact: true }).waitFor()
  assert.match(await waiting.innerText(), /Account unavailable/)
  await waiting
    .locator('.ov-signal')
    .filter({ hasText: 'Personal assignment' })
    .getByRole('button', { name: 'Connection settings' })
    .press('Enter')
  await recovery.getByText(help, { exact: true }).waitFor()
  assert.match(await panel.innerText(), /Default · Sign-in changed/)
  await recovery.getByRole('button', { name: /Open thread for Ada/ }).press('Enter')
  await panel.getByText(help, { exact: true }).waitFor()
  assert.match(await panel.locator('.rd-checkout-account').innerText(), /Default.*Sign-in changed/s)
  await page.keyboard.press('Escape')
  await recovery.waitFor()
  delete state.accountChanged
  await publish()
  await recovery
    .getByText(/Offline/)
    .first()
    .waitFor()
  assert.ok(!(await panel.innerText()).includes(help))
  assert.deepEqual(errors, [])
})
