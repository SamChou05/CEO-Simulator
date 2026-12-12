import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('connection settings refresh all accounts and keep single-account guidance compact', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for account settings checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } })
  page.setDefaultTimeout(4000)
  const errors = []
  const actions = []
  const refresh = Promise.withResolvers()
  const primary = { id: 'default', provider: 'codex', name: 'Default', online: true, signedIn: false }
  const work = { ...primary, id: 'b', name: 'Studio', signedIn: true, defaultModel: 'studio-large' }
  const spare = { ...primary, id: 'c', name: 'Remote', online: false, defaultModel: 'remote-small' }
  const project = makeProject('Garden', '/fixture/garden', 'main')
  const state = { projects: [project], online: true, signedIn: true, accounts: [work, primary, spare] }
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      actions.push(route.request().postDataJSON())
      await refresh.promise
      return route.fulfill({ json: { result: null } })
    }
    errors.push(path)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((snapshot) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(snapshot)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('aside .connection').press('Enter')
  const panel = page.getByRole('dialog')
  const list = panel.getByRole('list', { name: 'Codex accounts' })
  const rows = list.getByRole('listitem')
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const all = button('Refresh all')
  const publish = () => page.evaluate((data) => window.publish(data), state)
  await panel.getByText('1 of 3 online').waitFor()
  assert.equal(await rows.count(), 3)
  assert.match(await rows.nth(0).innerText(), /Studio\s+Codex · Default model · studio-large\s+Online/)
  assert.match(await rows.nth(1).innerText(), /Default\s+Codex\s+Signed out/)
  assert.match(await rows.nth(2).innerText(), /Remote\s+Codex · Last known default · remote-small\s+Offline/)
  await panel.getByText(/Choose an account in Find Codex threads/).waitFor()
  await button('Project').click()
  await panel.getByLabel('Team size limit').fill('7')
  await button('Connection').click()
  await all.press('Enter')
  await panel.getByText('Checking Codex…').waitFor()
  assert.ok(await all.isDisabled())
  primary.signedIn = true
  state.accounts = [spare, primary, work]
  refresh.resolve()
  await panel.getByText('2 of 3 online').waitFor()
  assert.ok(await all.isEnabled())
  assert.deepEqual(
    actions.map(({ type, project, key, ...data }) => [type, data]),
    [['reconnect', {}]],
  )
  await button('Project').click()
  assert.equal(await panel.getByLabel('Team size limit').inputValue(), '7')
  await button('Connection').click()

  await page.setViewportSize({ width: 320, height: 650 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  work.name = 'Studio'.repeat(18)
  work.defaultModel = 'model'.repeat(20)
  await publish()
  await rows.getByText(work.name).waitFor()
  await panel.locator('summary').filter({ hasText: 'Set up additional accounts' }).press('Enter')
  await panel.getByText('RELAY_CODEX_ACCOUNTS').waitFor()
  for (const el of [list, panel.locator('.pref-content')])
    assert.ok(await el.evaluate((node) => node.scrollWidth <= node.clientWidth + 1))

  state.accounts = [primary]
  await publish()
  await button('Reconnect').waitFor()
  assert.equal(await list.count(), 0)
  assert.equal(await all.count(), 0)
  delete state.accounts
  state.signedIn = false
  await publish()
  await panel.getByText(/Run codex login/).waitFor()
  assert.deepEqual(errors, [])
})
