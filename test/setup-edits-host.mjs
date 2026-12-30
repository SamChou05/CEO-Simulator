// Real Today UI, local database and workspace host. No provider is contacted.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const button = (root, name) => root.getByRole('button', { name, exact: typeof name === 'string' })
const click = (root, name) => button(root, name).click()
const saved = (page) => page.getByText('Saved on this device', { exact: true }).waitFor()
const canQuit = (page) =>
  page.evaluate(() => dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
async function fixture(t) {
  const relay = relayServer('setup-edits', { built: true })
  let browser
  t.after(() => relay.cleanup(browser))
  const url = await relay.start()
  browser = await chromium.launch()
  const context = await browser.newContext({ viewport: { width: 1120, height: 780 } })
  context.setDefaultTimeout(8000)
  const errors = []
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  await context.route('**/api/desks/routine-assist', (route) => {
    errors.push('Unexpected call to assistant')
    return route.abort()
  })
  t.after(() => assert.deepEqual(errors, []))
  async function open() {
    const page = await context.newPage()
    await page.goto(url + '/#start')
    await field(page, 'Message Relay').waitFor()
    return page
  }
  return { relay, page: await open(), open }
}

// A dispatched paste event skips Chromium's native maxLength handling. Exercise
// the real paste shortcut with the isolated headless browser's clipboard.
async function pasteAtLimit(page, label, limit, dismiss) {
  const input = field(page, label)
  const original = 'A old Z'
  const replacement = 'x'.repeat(limit - 'A 📎 Z'.length) + '📎'
  const tooLong = replacement + '!'
  const warning = page.getByRole('alertdialog', { name: 'Paste too long' })
  const paste = async (text) => {
    await page.evaluate((text) => navigator.clipboard.writeText(text), text)
    await page.keyboard.press('ControlOrMeta+v')
  }
  await input.fill(original)
  await saved(page)
  await input.evaluate((el) => el.setSelectionRange(2, 5, 'backward'))
  await paste(tooLong)
  await warning.waitFor()
  assert.match(await warning.innerText(), /Shorten the paste by 1 character /)
  assert.ok(
    await warning.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return rect.top >= 0 && rect.bottom <= innerHeight && el.contains(document.activeElement)
    }),
  )
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), tooLong)
  if (dismiss === 'click') await click(warning, 'Back to editing')
  else await page.keyboard.press(dismiss)
  await warning.waitFor({ state: 'hidden' })
  await input.and(page.locator(':focus')).waitFor()
  assert.equal(await input.inputValue(), original)
  assert.deepEqual(await input.evaluate((el) => [el.selectionStart, el.selectionEnd]), [2, 5])
  await paste(replacement)
  const expected = 'A ' + replacement + ' Z'
  assert.equal(await input.inputValue(), expected)
  assert.equal(await warning.count(), 0)
  await saved(page)
  return expected
}

test('switching to an app and back keeps the whole routine prompt beyond the app limit', async (t) => {
  const { page } = await fixture(t)
  await click(page, 'Writing routine')
  const prompt = 'Use these notes.\n'.repeat(235) + 'Done.'
  await field(page, 'Describe your routine').fill(prompt)
  await click(page, 'Custom app')
  assert.equal(await field(page, 'Describe your app').inputValue(), prompt)
  await field(page, 'App name').fill('Project review')
  await page.getByText('Shorten your request to 2,400 characters.').waitFor()
  assert.equal(await button(page, 'Continue to designer').isDisabled(), true)
  await saved(page)
  await page.reload()
  assert.equal(await field(page, 'Describe your app').inputValue(), prompt)
  await click(page, 'Writing routine')
  assert.equal(await field(page, 'Describe your routine').inputValue(), prompt)
})

test('setup rejects a whole oversized paste and accepts exact-fit replacements', async (t) => {
  const { page } = await fixture(t)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: page.url() })
  await page.setViewportSize({ width: 840, height: 560 })
  await click(page, 'Writing routine')
  await pasteAtLimit(page, 'Describe your routine', 4000, 'Escape')
  await click(page, 'Custom app')
  await pasteAtLimit(page, 'App name', 48, 'click')
  await pasteAtLimit(page, 'Describe your app', 2400, 'Enter')
  assert.equal(await button(page, 'Continue to designer').isEnabled(), true)
})

test('manual setup protects names, fields and instructions from truncated pastes', async (t) => {
  const { page } = await fixture(t)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: page.url() })
  await page.setViewportSize({ width: 840, height: 560 })
  await click(page, 'Start from scratch')
  const name = await pasteAtLimit(page, 'Workspace name', 48, 'Enter')
  const label = await pasteAtLimit(page, 'Field 1', 60, 'Escape')
  const steps = await pasteAtLimit(page, 'Draft instructions', 2000, 'click')
  await page.reload()
  assert.equal(await field(page, 'Workspace name').inputValue(), name)
  assert.equal(await field(page, 'Field 1').inputValue(), label)
  assert.equal(await field(page, 'Draft instructions').inputValue(), steps)
})

test('a stale discard leaves the other change intact and parallel edits save independent setups', async (t) => {
  const { page, open } = await fixture(t)
  await click(page, 'Custom app')
  await field(page, 'App name').fill('Exhibit')
  await field(page, 'Describe your app').fill('Original description')
  await saved(page)
  const other = await open()
  await click(other, 'App setup · Exhibit')
  await click(other, 'Discard…')
  await field(page, 'App name').fill('Exhibit A')
  await saved(page)
  await click(other, 'Discard setup')
  await other
    .getByRole('alert')
    .filter({ hasText: /changed in another window/ })
    .waitFor()
  assert.equal(await field(other, 'App name').inputValue(), 'Exhibit')
  await field(other, 'App name').fill('Exhibit B')
  await other.getByText(/separate copy/).waitFor()
  await saved(other)
  await other.reload()
  assert.equal(await field(other, 'App name').inputValue(), 'Exhibit B')
  await click(other, 'Back to chat')
  await click(other, 'App setup · Exhibit A')
  assert.equal(await field(other, 'Describe your app').inputValue(), 'Original description')
  await click(other, 'Back to chat')
  await click(other, 'App setup · Exhibit B')
  await click(other, 'Discard…')
  await click(other, 'Discard setup')
  await field(other, 'Message Relay').waitFor()
  const third = await open()
  await button(third, 'App setup · Exhibit A').waitFor()
  assert.equal(await button(third, 'App setup · Exhibit B').count(), 0)
})

test('failed setup writes guard Quit and can recover through a same-tab reload', async (t) => {
  const { page, open } = await fixture(t)
  await click(page, 'Writing routine')
  await field(page, 'Describe your routine').fill('Earlier version')
  await saved(page)
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name, ...args) => {
      if (name === 'relay-setups') throw Error('Simulated unavailable storage')
      return open(name, ...args)
    }
  })
  await field(page, 'Describe your routine').fill('Unsent Friday summary')
  await button(page, 'Retry save').waitFor()
  assert.equal(await canQuit(page), false)
  await click(page, 'Back to chat')
  await page.getByText(/Some setup edits/).waitFor()
  await click(page, 'New chat')
  assert.equal(await canQuit(page), false)
  await click(page, 'Routine setup · Unsent Friday summary')
  await page.reload()
  await saved(page)
  assert.equal(await field(page, 'Describe your routine').inputValue(), 'Unsent Friday summary')
  assert.equal(await canQuit(page), true)
  const next = await open()
  await button(next, 'Routine setup · Unsent Friday summary').waitFor()
  assert.equal(await button(next, /^Routine setup/).count(), 1)
  await click(next, 'Routine setup · Unsent Friday summary')
  assert.equal(await field(next, 'Describe your routine').inputValue(), 'Unsent Friday summary')
})

test('Retry save after a failed first write releases Quit protection', async (t) => {
  const { page, open } = await fixture(t)
  await click(page, 'Custom app')
  await page.evaluate(() => {
    const open = indexedDB.open.bind(indexedDB)
    indexedDB.open = (name, ...args) => {
      if (name === 'relay-setups') {
        indexedDB.open = open
        throw Error('Simulated unavailable storage')
      }
      return open(name, ...args)
    }
  })
  await field(page, 'App name').fill('Exhibitors')
  await button(page, 'Retry save').waitFor()
  assert.equal(await canQuit(page), false)
  await click(page, 'Retry save')
  await saved(page)
  assert.equal(await canQuit(page), true)
  await click(await open(), 'App setup · Exhibitors')
})

test('a legacy tab upgrades its edited fields, including empty ones, and changing the prompt preserves them', async (t) => {
  const { page, open } = await fixture(t)
  await page.evaluate(() => {
    sessionStorage.setItem(
      'relay:routine-setup',
      JSON.stringify({
        prompt: 'Prepare monthly updates',
        routine: { name: 'Operations', fields: ['Owner', ''], instructions: 'Describe open items.' },
      }),
    )
    sessionStorage.setItem('relay:home-chat', 'false')
  })
  await page.reload()
  await saved(page)
  assert.equal(await field(page, 'Field 2').inputValue(), '')
  assert.equal(await button(page, 'Create workspace').isDisabled(), true)
  await click(page, 'Back')
  await field(page, 'Describe your routine').fill('Weekly update')
  await click(page, 'Return to fields')
  await saved(page)
  assert.equal(await field(page, 'Draft instructions').inputValue(), 'Describe open items.')
  assert.equal(await page.evaluate(() => sessionStorage.getItem('relay:routine-setup')), null)
  const next = await open()
  await click(next, 'Routine setup · Operations')
  assert.equal(await field(next, 'Field 1').inputValue(), 'Owner')
  await click(next, 'Back')
  assert.equal(await field(next, 'Describe your routine').inputValue(), 'Weekly update')
  await click(next, /^Meeting follow-up/)
  await saved(next)
  await click(next, 'Back to chat')
  await button(next, 'Routine setup · Meeting follow-up').waitFor()
  await click(next, 'Routine setup · Operations')
  assert.equal(await field(next, 'Field 2').inputValue(), '')
})

test('retry after an interrupted create reuses the workspace identity across windows', async (t) => {
  const { page, open, relay } = await fixture(t)
  await click(page, 'Start from scratch')
  await field(page, 'Workspace name').fill('Team bulletin')
  await field(page, 'Draft instructions').fill('Write a short weekly summary.')
  await saved(page)
  const creates = []
  await page.context().route('**/api/desks/routines', async (route) => {
    const body = route.request().postDataJSON()
    if (body?.action !== 'create') return route.continue()
    creates.push(body.space)
    if (creates.length > 1) return route.continue()
    const result = await route.fetch()
    assert.ok(result.ok())
    return route.fulfill({ status: 503, json: { error: 'Lost response' } })
  })
  await click(page, 'Create workspace')
  await page.getByText('Lost response', { exact: true }).waitFor()
  await page.close()
  const next = await open()
  await click(next, 'Routine setup · Team bulletin')
  await click(next, 'Create workspace')
  await field(next, 'Notes').waitFor()
  assert.equal(creates.length, 2)
  assert.equal(creates[0], creates[1])
  assert.equal((await relay.state()).customSpaces.length, 1)
  await click(next, 'Today')
  await field(next, 'Message Relay').waitFor()
  assert.equal(await button(next, 'Routine setup · Team bulletin').count(), 0)
})
