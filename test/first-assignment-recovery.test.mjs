import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { start } from './helpers/team-project.mjs'

const field = (page, name = 'First assignment') => page.getByRole('textbox', { name, exact: true })
const button = (page, name) => page.getByRole('button', { name, exact: true })
const mode = (page) => page.getByRole('combobox', { name: 'Assignment mode' })
const saved = (page) =>
  page.waitForFunction(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const restored = (page) => page.getByText(/Restored draft/).waitFor()
const goal = 'Fix the checkout total.\nVerify 5 × 4 and returns.'
const criteria = '  Include a regression test.\nPreserve the API.  '

test(
  'a closed browser and restarted offline host recover the exact project, team and expected result',
  { timeout: 60000 },
  async (t) => {
    const built = process.env.RELAY_TEST_BUILT === '1'
    const bundle = !built && (await workspaceBundle({ production: true, fonts: true }))
    const app = relayServer('first-recovery', { built })
    let browser
    const sent = []
    const errors = []
    t.after(async () => {
      await app.cleanup(browser)
      assert.deepEqual(errors, [])
    })
    const repo = join(app.home, 'Orchard')
    const other = join(app.home, 'Other')
    for (const cwd of [repo, other])
      execFileSync('git', ['init', '--quiet', '-b', 'main', cwd], { env: app.env })
    async function launch() {
      const url = await app.start()
      browser = await chromium.launchPersistentContext(join(app.home, 'test-browser'), {
        viewport: { width: 1024, height: 640 },
      })
      browser.setDefaultTimeout(6000)
      await browser.route('**/*', (route) => {
        const target = new URL(route.request().url())
        if (target.origin !== url) return route.abort()
        if (bundle && target.pathname === '/')
          return route.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
          })
        if (bundle && target.pathname === '/app.css')
          return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
        if (bundle && target.pathname === '/app.js')
          return route.fulfill({ contentType: 'text/javascript', body: bundle('.js') })
        return route.continue()
      })
      browser.on('request', (r) => {
        if (r.url() === url + '/api/action' && r.postDataJSON().type === 'startFirstTask')
          sent.push(r.postDataJSON())
      })
      const page = browser.pages()[0]
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(url)
      return page
    }
    async function restart(page) {
      await saved(page)
      await browser.close()
      await app.stop()
      return launch()
    }
    async function open(page, cwd) {
      await button(page.locator('.side-bottom'), 'Open repository').click()
      const dialog = page.getByRole('dialog', { name: 'Open repository' })
      await dialog.getByLabel('Repository path').fill(cwd)
      await button(dialog, 'Open repository').click()
      await field(page).waitFor()
      await dialog.waitFor({ state: 'hidden' })
    }
    let page
    try {
      page = await launch()
    } catch (error) {
      if (error.message.includes("Executable doesn't exist")) return t.skip('Install Playwright Chromium')
      throw error
    }
    await open(page, repo)
    await field(page).fill(goal)
    await page.getByRole('checkbox', { name: 'Review result' }).check()
    await field(page, 'Expected result').fill(criteria)
    await mode(page).selectOption('pair')
    await button(page, 'How to connect').click()
    await page.getByRole('dialog', { name: 'Settings' }).waitFor()
    page = await restart(page)
    await restored(page)
    assert.equal(await mode(page).inputValue(), 'pair')
    assert.equal(await field(page).inputValue(), goal)
    assert.equal(await field(page, 'Expected result').inputValue(), criteria)
    await page.getByText(/Restored draft.*Rio \+ Scout.*Default.*main/).waitFor()
    // Both real windows start with the same copy. Only an explicit edit
    // forks that version, and discarding the fork must not remove the first.
    const second = await browser.newPage()
    await second.goto(page.url())
    await restored(second)
    // A suspended window may miss both the notification and the focus refresh.
    const sleeping = await browser.newPage()
    await sleeping.addInitScript(() => {
      window.BroadcastChannel = undefined
      window.addEventListener('focus', (event) => event.stopImmediatePropagation())
    })
    await sleeping.goto(page.url())
    await restored(sleeping)
    await field(page).fill(goal + ' Include discounts.')
    await button(second, 'Keep a separate copy').waitFor()
    await field(second).press('ControlOrMeta+Enter')
    assert.ok(await button(sleeping, 'Queue pair').isEnabled())
    await field(sleeping).press('ControlOrMeta+Enter')
    await button(sleeping, 'Keep a separate copy').waitFor()
    await sleeping.close()
    assert.deepEqual(sent, [])
    await field(second).fill('Second window version')
    await saved(second)
    const choices = page.getByRole('combobox', { name: 'Open another first assignment' })
    await choices.waitFor()
    assert.equal(await field(page).inputValue(), goal + ' Include discounts.')
    await choices.selectOption({ index: 1 })
    assert.equal(await field(page).inputValue(), 'Second window version')
    await button(page, 'Discard draft').click()
    await saved(page)
    await second.close()
    await page.reload()
    await restored(page)
    assert.equal(await field(page).inputValue(), goal + ' Include discounts.')
    assert.equal(await choices.count(), 0)
    await field(page).fill(goal)
    await mode(page).selectOption('solo')
    assert.ok(await page.getByRole('checkbox', { name: 'Review result' }).isChecked())
    await mode(page).selectOption('pair')
    await open(page, other)
    assert.equal(await field(page).inputValue(), '')
    await field(page).fill('Review only the other repository.')
    await mode(page).selectOption('lead')
    page = await restart(page)
    await restored(page)
    assert.equal(await mode(page).inputValue(), 'lead')
    assert.equal(await field(page).inputValue(), 'Review only the other repository.')
    await button(page, 'Orchard').click()
    await page.getByText(/Restored draft.*Rio \+ Scout/).waitFor()
    assert.equal(await field(page).inputValue(), goal)
    assert.deepEqual(sent, [])
    await field(page, 'Expected result').press('ControlOrMeta+Enter')
    await field(page, 'Message Rio').waitFor()
    assert.equal(sent.length, 1)
    const current = (await app.state()).projects.find((p) => p.cwd === repo)
    assert.equal(sent[0].project, current.id)
    assert.equal(sent[0].expected, criteria.trim())
    assert.equal(sent[0].mode, 'pair')
    assert.deepEqual(
      current.workers.map((w) => w.name),
      ['Rio', 'Scout'],
    )
    assert.equal(current.tasks[1].review, true)
    page = await restart(page)
    await page.getByRole('heading', { name: 'Orchard', exact: true }).waitFor()
    assert.equal(await field(page).count(), 0)
    assert.equal(sent.length, 1)
  },
)

test('failed writes protect quit and never silently adopt a changed account or checkout', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, actions, relay, p, button } = app
  await assignment.fill(goal)
  await saved(page)
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === 'relay-first-assignments')
        throw new DOMException('Full', 'QuotaExceededError')
      return add.apply(this, args)
    }
  })
  await assignment.fill(goal + ' Check discounts.')
  await button('Retry save').waitFor()
  assert.equal(
    await page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))),
    false,
  )
  await assignment.press('ControlOrMeta+Enter')
  assert.deepEqual(actions, [])
  await app.reload()
  await button('Retry save').waitFor()
  assert.equal(await assignment.inputValue(), goal + ' Check discounts.')
  await button('Retry save').click()
  await saved(page)
  await app.reload()
  await restored(page)
  assert.equal(await assignment.inputValue(), goal + ' Check discounts.')
  const publish = (snapshot) => page.evaluate((s) => window.publish(s), snapshot)
  const original = relay.snapshot()
  const peer = { id: 'other', provider: 'codex', name: 'Other', signedIn: true, online: true }
  const account = { ...peer, id: 'default', name: 'Default' }
  for (const accounts of [
    [peer],
    [account, account],
    [{ ...account, provider: 'claude' }],
    [{ ...account, accountChanged: true }],
  ]) {
    await publish({ ...original, accounts })
    await page.getByText(/Check the Default Codex account/).waitFor()
    await assignment.press('ControlOrMeta+Enter')
    assert.deepEqual(actions, [])
  }
  await publish({ ...original, accounts: [{ ...account, name: 'Replacement' }] })
  await button('Use current settings').waitFor()
  await assignment.press('ControlOrMeta+Enter')
  p.branch = 'release'
  await publish(relay.snapshot())
  await button('Use current settings').waitFor()
  await assignment.press('ControlOrMeta+Enter')
  assert.deepEqual(actions, [])
  await button('Use current settings').click()
  assert.equal(await assignment.inputValue(), goal + ' Check discounts.')
  assert.ok(await button('Queue task').isEnabled())
})

test('a restored pair never silently switches directories or assigns work to a new roster', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, actions, relay, p, button } = app
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await assignment.fill(goal)
  await mode(page).selectOption('pair')
  await saved(page)
  await app.reload()
  await restored(page)
  const cwd = p.cwd
  p.cwd = '/different-checkout'
  await publish()
  await page.waitForFunction(() => document.querySelector('.first-composer textarea')?.value === '')
  p.cwd = cwd
  await publish()
  await restored(page)
  assert.equal(await assignment.inputValue(), goal)
  const lead = { id: 'other', name: 'Morgan', skin: 0, role: 'Developer', lead: true, chat: [] }
  p.workers = [{ ...lead, accountId: 'someone-else' }]
  await publish()
  await page
    .locator('.first-recovery')
    .getByText(/Rio \+ Scout/)
    .waitFor()
  const handoff = page.getByRole('button', { name: /Use in new task/ })
  assert.equal(await handoff.count(), 0)
  await assignment.press('ControlOrMeta+Enter')
  p.workers = [lead]
  await publish()
  await button('Use in new task · Morgan').waitFor()
  await assignment.press('ControlOrMeta+Enter')
  assert.deepEqual(actions, [])
  assert.equal(await assignment.inputValue(), goal)
})
