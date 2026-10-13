import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('List identifies the exact profile and filters only by visible account information', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Garden', '/fixture', 'main')
  const accounts = ['default', 'work'].map((id) => ({
    id,
    name: id === 'work' ? 'Studio' : 'Personal',
    online: true,
    signedIn: true,
    provider: 'codex',
    models: [],
  }))
  p.workers = ['agent-111111', 'agent-222222', 'helper'].map((id, skin) => ({
    id,
    name: skin === 2 ? 'Ivy' : 'Morgan',
    role: 'Engineer',
    skin,
    accountId: skin === 1 ? 'work' : 'default',
    chat: [{ role: 'agent', id: 'same', text: 'Reply for ' + id, at: 1 }],
  }))
  const [personal, studio, solo] = p.workers
  delete personal.accountId
  delete studio.accountId
  studio.run = { task: 'build', key: 'run', turn: 'test-turn' }
  p.tasks = [
    { id: 'build', worker: studio.id, title: 'Compile assets', status: 'working', deps: [], at: 1 },
    { id: 'verify', worker: solo.id, title: 'Check bundle', status: 'waiting', deps: ['build'], at: 2 },
  ]
  const state = { projects: [p], online: true, signedIn: true, accounts: [accounts[0]] }
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1360, height: 820 } })
  page.setDefaultTimeout(4000)
  const actions = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      actions.push(route.request().postDataJSON())
      return route.fulfill({ json: { result: 'created' } })
    }
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    localStorage.setItem('relay:view', 'list')
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (data) => fn({ data: JSON.stringify(data) })
        window.publish(s)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })

  const publish = () =>
    page.evaluate(async (data) => {
      window.publish(data)
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    }, state)
  const rows = page.locator('.thread-item')
  const label = '.thread-account'
  const row = (text) => rows.filter({ hasText: text })
  const query = page.locator('.work input[type=search]')
  await row('Morgan · 222222').waitFor()
  assert.equal(await rows.locator(label).count(), 0)
  const [main, work] = accounts
  studio.accountId = work.id
  state.accounts = accounts
  p.demo = true
  await publish()
  assert.equal(await rows.locator(label).count(), 0)
  p.demo = false
  await publish()
  const busy = row('Morgan · 222222')
  assert.equal(await busy.locator(label).innerText(), 'Codex · Studio')
  assert.equal(await row('111111').locator(label).innerText(), 'Codex · Personal')
  assert.match(await busy.locator('button.inline').getAttribute('aria-description'), /Codex · Studio/)
  const exact = async (term) => {
    await query.fill(term)
    assert.equal(await rows.count(), 1)
    assert.match(await rows.innerText(), /Morgan · 222222/)
  }
  await exact('codex studio')
  await exact('Codex · Studio')
  await busy.locator('button.inline').press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Reply for ' + studio.id, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await query.clear()
  work.name = 'Personal'
  await publish()
  await exact('Personal #2')
  p.workers.reverse()
  accounts.reverse()
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Codex · Personal #2')
  await query.clear()
  await page.setViewportSize({ width: 320, height: 720 })
  work.online = false
  work.name = 'Laboratory'.repeat(10)
  await publish()
  assert.match(await busy.locator(label).innerText(), /Laboratory.*Offline/)
  assert.match(await busy.innerText(), /Engineer/)
  assert.match(await row('Check bundle').locator('.thread-reason').innerText(), /Morgan.*Compile assets/)
  for (const width of [320, 390, 780, 1280]) {
    await page.setViewportSize({ width, height: 720 })
    const clipped = await rows.evaluateAll((items) =>
      items.flatMap((item) =>
        [
          item,
          ...item.querySelectorAll(
            '.thread-account,.thread-reason,button.grow strong,button.inline strong,button.inline small',
          ),
        ]
          .filter(
            (el) =>
              el.scrollWidth > el.clientWidth + 1 ||
              el.scrollHeight > el.clientHeight + 1 ||
              el.getBoundingClientRect().right > innerWidth + 1,
          )
          .map((el) => [el.className, el.textContent, el.clientWidth, el.scrollWidth]),
      ),
    )
    assert.deepEqual(clipped, [], width + 'px ' + JSON.stringify(clipped))
  }
  await page.setViewportSize({ width: 320, height: 720 })
  work.name = 'Studio'
  work.online = true
  work.signedIn = false
  await publish()
  await exact('signed OUT')
  await query.clear()
  studio.threadAccountMismatch = true
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Codex · Account mismatch')
  delete studio.threadAccountMismatch
  state.accounts = [main, work, { ...work, name: 'Other' }]
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Codex · Ambiguous account')
  state.accounts = [main]
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Codex · Account unavailable')
  await exact('unavailable')
  await query.clear()
  state.accounts = [main, { ...work, provider: 'claude', signedIn: true }]
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Codex · Account mismatch')
  studio.provider = 'claude'
  await publish()
  assert.equal(await busy.locator(label).innerText(), 'Claude · Studio')
  delete studio.provider
  work.signedIn = true
  delete state.accounts
  await publish()
  assert.match(await row('111111').locator(label).innerText(), /^Codex · Default/)
  assert.match(await busy.locator(label).innerText(), /Account unavailable/)
  state.accounts = accounts
  for (const name of ['https://private.invalid', '/Users/private/home', 'sk-private-secret']) {
    Object.assign(work, { name, home: '/private', token: 'private', url: 'https://private.invalid' })
    await publish()
    assert.doesNotMatch(await busy.evaluate((el) => el.outerHTML), /private/)
    await query.fill('private')
    assert.equal(await rows.count(), 0)
    await query.clear()
  }
  work.name = 'Studio'
  solo.archived = true
  await publish()
  await page.getByRole('button', { name: 'Archived', exact: true }).click()
  await query.fill('Personal')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Ivy/)
  assert.equal(await rows.locator(label).innerText(), 'Codex · Personal')
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})
