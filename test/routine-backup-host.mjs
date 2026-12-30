// Production Today, an isolated browser profile and local SQLite. No provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'

const field = (page, name) => page.getByRole('textbox', { name, exact: true })
const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const click = (page, name) => button(page, name).click()
const nav = (page) => page.getByRole('group', { name: 'Workspaces', exact: true })
const recent = (page) => page.getByRole('region', { name: 'Continue working' })
const warning = (page) => page.getByRole('alert').filter({ hasText: 'only in this window' })

async function checkQuit(page, allowed) {
  const result = await page.evaluate(() =>
    ['relay:can-quit', 'beforeunload'].map((name) =>
      window.dispatchEvent(new Event(name, { cancelable: true })),
    ),
  )
  assert.deepEqual(result, [allowed, allowed])
}

async function fixture(t) {
  const relay = relayServer('routine-backup', { built: true })
  const errors = []
  let browser, url
  t.after(async () => {
    await relay.cleanup(browser)
    assert.deepEqual(errors, [])
  })
  async function open() {
    const page = await browser.newPage()
    await page.goto(url + '/#personal')
    await field(page, 'Message Relay').waitFor()
    return page
  }
  async function launch() {
    url = await relay.start()
    browser = await chromium.launchPersistentContext(join(relay.home, 'profile'), {
      env: relay.env,
      viewport: { width: 840, height: 560 },
    })
    browser.setDefaultTimeout(8000)
    browser.on('weberror', (e) => errors.push(e.error().message))
    await browser.route('**/*', (route) => {
      const request = new URL(route.request().url())
      if (request.origin === url && !request.pathname.endsWith('-assist')) return route.continue()
      errors.push(request.pathname)
      return route.abort()
    })
    return open()
  }
  async function restart() {
    await browser.close()
    await relay.stop()
    return launch()
  }
  const page = await launch()
  await click(page, /^Client update/)
  await click(page, 'Create workspace')
  await field(page, 'Entry title').fill('Bluewater delivery')
  await field(page, 'Next steps').fill('Confirm supplier quotes.')
  await checkQuit(page, true)
  return { page, open, restart }
}

// Fill this test origin's actual quota. Avoid replacing or removing a Relay key.
async function fillStorage(page) {
  await page.evaluate(() => {
    let i = 0
    for (const size of [128 * 1024, 4096, 128]) {
      const text = 'x'.repeat(size)
      for (let j = 0; j < 100; j++) {
        try {
          localStorage.setItem('fixture:' + i++, text)
        } catch (error) {
          if (error.name !== 'QuotaExceededError') throw error
          break
        }
      }
    }
  })
}

test('a routine draft blocks quit across Today until retry saves the exact edits after a quota failure', async (t) => {
  const { page, restart } = await fixture(t)
  await fillStorage(page)
  const title = 'Renewals to complete before February 24'
  const steps = 'Confirm the new deadline and get facilities approval first.  '
  await field(page, 'Entry title').fill(title)
  await field(page, 'Next steps').fill(steps)
  await warning(page).waitFor()
  await checkQuit(page, false)
  await click(nav(page), 'Today')
  await warning(page).waitFor()
  await button(recent(page), /Bluewater delivery/).waitFor()
  await checkQuit(page, false)
  await click(page, 'Retry backup')
  await warning(page)
    .getByText(/Reopen the routine/)
    .waitFor()
  await checkQuit(page, false)
  await page.evaluate(() => localStorage.removeItem('fixture:0'))
  await click(page, 'Retry backup')
  await warning(page).waitFor({ state: 'hidden' })
  await button(recent(page), /Renewals to complete/).waitFor()
  await checkQuit(page, true)
  const next = await restart()
  await click(recent(next), /Renewals to complete/)
  const review = next.getByRole('dialog', { name: 'Review browser draft' })
  assert.equal(await field(review, 'Next steps').inputValue(), steps)
  await click(review, 'Reopen draft')
  assert.equal(await field(next, 'Entry title').inputValue(), title)
  await checkQuit(next, true)
})

test('retry on a reloaded Today preserves an independent edit made in a second window', async (t) => {
  const { page, open, restart } = await fixture(t)
  const other = await open()
  await click(recent(other), /Bluewater delivery/)
  await click(other, 'Reopen draft')
  await fillStorage(page)
  await field(page, 'Entry title').fill('Revision for Monday')
  await warning(page).waitFor()
  await click(nav(page), 'Today')
  await field(page, 'Message Relay').waitFor()
  await page.reload()
  await warning(page).waitFor()
  await checkQuit(page, false)
  await other.evaluate(() => localStorage.removeItem('fixture:0'))
  await field(other, 'Entry title').fill('Revision for Thursday')
  await button(recent(page), /Revision for Thursday/).waitFor()
  await click(page, 'Retry backup')
  await button(recent(page), /Revision for Monday/).waitFor()
  await checkQuit(page, true)
  const next = await restart()
  await button(recent(next), /Revision for Monday/).waitFor()
  await button(recent(next), /Revision for Thursday/).waitFor()
  assert.equal(await button(recent(next), /^Entry ·/).count(), 2)
})

test('failed session and backup writes keep a first draft guarded until an editor retry succeeds', async (t) => {
  const { page } = await fixture(t)
  await click(page, 'Clear for next')
  await click(page, 'Clear draft')
  await page.evaluate(() => {
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('relay:routine-')) throw new DOMException('Unavailable', 'QuotaExceededError')
      return set.call(this, key, value)
    }
    window.restoreStorage = () => {
      Storage.prototype.setItem = set
    }
  })
  await field(page, 'Entry title').fill('Only in memory')
  await field(page, 'Next steps').fill('Use the current review copy')
  await click(nav(page), 'Today')
  await warning(page).waitFor()
  await checkQuit(page, false)
  await click(nav(page), 'Client update')
  assert.equal(await field(page, 'Next steps').inputValue(), 'Use the current review copy')
  await click(page, 'Retry backup')
  await page.getByText(/Backup failed again/).waitFor()
  await checkQuit(page, false)
  await page.evaluate(() => window.restoreStorage())
  await click(page, 'Retry backup')
  await page.getByText('Draft backed up on this device.').waitFor()
  await checkQuit(page, true)
  await click(nav(page), 'Today')
  await button(recent(page), /Only in memory/).waitFor()
})

test('clearing one draft keeps the other protected until its entry save is confirmed', async (t) => {
  const { page } = await fixture(t)
  await click(nav(page), 'Today')
  await click(page, 'New routine')
  await click(page, /^Meeting follow-up/)
  await click(page, 'Create workspace')
  await field(page, 'Entry title').waitFor()
  await fillStorage(page)
  await field(page, 'Entry title').fill('Meeting recap')
  await field(page, 'Output').fill('Share the installation schedule.')
  await warning(page).waitFor()
  await click(nav(page), 'Client update')
  await field(page, 'Entry title').fill('Delivery changes')
  await warning(page).waitFor()
  await click(nav(page), 'Today')
  await warning(page).filter({ hasText: '2 routine drafts' }).waitFor()
  await click(nav(page), 'Client update')
  await click(page, 'Clear for next')
  await click(page, 'Clear draft')
  await checkQuit(page, false)
  await click(nav(page), 'Meeting follow-up')
  await click(page, 'Save entry')
  await page.getByText('Entry saved.', { exact: true }).waitFor()
  await checkQuit(page, true)
  await click(nav(page), 'Today')
  await field(page, 'Message Relay').waitFor()
  assert.equal(await warning(page).count(), 0)
})

test('two windows see both versions of a report and keep the open draft when its saved entry is removed', async (t) => {
  const { page, open, restart } = await fixture(t)
  const rows = (p) => p.locator('.routine-history li')
  const search = (p) => p.getByRole('searchbox', { name: 'Search history' })
  await field(page, 'Output').fill('Original delivery date')
  await click(page, 'Save entry')
  await page.getByText('Entry saved.').waitFor()
  const other = await open()
  await click(nav(other), 'Client update')
  await click(other, 'Open Bluewater delivery')
  await field(page, 'Output').fill('Monday at nine')
  await field(other, 'Output').fill('Thursday at noon')
  await Promise.all([click(page, 'Save entry'), click(other, 'Save entry')])
  for (const p of [page, other]) {
    await rows(p).nth(2).waitFor()
    assert.equal(await rows(p).count(), 3)
    await search(p).fill(p === page ? 'Thursday' : 'Monday')
    await p.getByText('1 match', { exact: true }).waitFor()
  }
  await field(page, 'Output').focus()
  await click(other, 'Remove Bluewater delivery')
  await click(other, 'Remove entry')
  await page.getByText(/This entry was removed from history/).waitFor()
  assert.equal(await field(page, 'Output').inputValue(), 'Monday at nine')
  assert.ok(await field(page, 'Output').evaluate((node) => node === document.activeElement))
  assert.equal(await search(page).inputValue(), 'Thursday')
  assert.equal(await page.locator('.routine-state').innerText(), 'Unsaved')
  assert.equal(await page.getByText('Entry saved.').count(), 0)
  assert.ok(await button(page, 'Save entry').isEnabled())
  assert.equal(await field(other, 'Output').inputValue(), 'Thursday at noon')
  await button(other, 'Review draft: Bluewater delivery').waitFor()
  const fresh = await restart()
  await click(nav(fresh), 'Client update')
  await click(fresh, 'Review draft: Bluewater delivery')
  await click(fresh, 'Reopen draft')
  assert.equal(await field(fresh, 'Output').inputValue(), 'Monday at nine')
  assert.equal(await rows(fresh).count(), 2)
  await click(fresh, 'Save entry')
  await rows(fresh).nth(2).waitFor()
})

test('a delayed save response cannot resurrect an entry removed elsewhere, even after a failed refresh', async (t) => {
  const { page, open } = await fixture(t)
  const other = await open()
  await click(nav(other), 'Client update')
  await field(other, 'Entry title').waitFor()
  const release = Promise.withResolvers()
  t.after(release.resolve)
  let blockRefresh = false
  await page.route('**/api/desks/routines', async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === 'inspect' && blockRefresh) return route.abort()
    if (action !== 'save') return route.continue()
    const response = await route.fetch()
    await release.promise
    await route.fulfill({ response })
  })
  await field(page, 'Output').fill('Text in flight')
  await click(page, 'Save entry')
  await button(page, 'Open Bluewater delivery').waitFor()
  blockRefresh = true
  await click(other, 'Remove Bluewater delivery')
  await click(other, 'Remove entry')
  const failure = page.getByRole('alert').filter({ hasText: 'Could not refresh saved entries' })
  await failure.waitFor()
  blockRefresh = false
  await click(failure, 'Retry')
  await button(page, 'Open Bluewater delivery').waitFor({ state: 'hidden' })
  release.resolve()
  await page.getByText(/This entry was removed from history/).waitFor()
  await button(page, 'Save entry').waitFor()
  assert.equal(await field(page, 'Output').inputValue(), 'Text in flight')
  assert.ok(await button(page, 'Save entry').isEnabled())
  assert.equal(await button(page, 'Open Bluewater delivery').count(), 0)
  await button(other, 'Review draft: Bluewater delivery').waitFor()
})

test('a lost save receipt resolves from the matching live entry without a retry or reload', async (t) => {
  const { page } = await fixture(t)
  let saves = 0
  const refresh = Promise.withResolvers()
  t.after(refresh.resolve)
  await page.route('**/api/desks/routines', async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === 'inspect') await refresh.promise
    if (action !== 'save') return route.continue()
    saves++
    assert.equal((await route.fetch()).status(), 200)
    await route.abort()
  })
  await field(page, 'Output').fill('Only once')
  await click(page, 'Save entry')
  await page.locator('.routine-entry [role=alert]').waitFor()
  refresh.resolve()
  await page.getByText('Entry saved.', { exact: true }).waitFor()
  assert.equal(await page.locator('.routine-entry [role=alert]').count(), 0)
  assert.equal(await page.locator('.routine-history li').count(), 1)
  assert.equal(await field(page, 'Output').inputValue(), 'Only once')
  assert.ok(await button(page, 'Save entry').isDisabled())
  assert.equal(saves, 1)
})

test('Today opens the exact saved entry after restart when both save receipt and refresh were lost', async (t) => {
  const { page, restart } = await fixture(t)
  const output = 'Bluewater · 23 approvals\nVerify account 12 before delivery.'
  await field(page, 'Output').fill(output)
  let saves = 0
  await page.route('**/api/desks/routines', async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === 'inspect') return route.abort()
    if (action !== 'save') return route.continue()
    saves++
    assert.equal((await route.fetch()).status(), 200)
    await route.abort()
  })
  await click(page, 'Save entry')
  await page.locator('.routine-entry [role=alert]').waitFor()
  const next = await restart()
  await click(recent(next), /Bluewater delivery/)
  const saved = next.getByRole('dialog', { name: 'Saved entry' })
  await saved.waitFor()
  assert.equal(await field(saved, 'Output').inputValue(), output)
  assert.equal(await field(saved, 'Next steps').inputValue(), 'Confirm supplier quotes.')
  await click(saved, 'Close')
  assert.equal(await next.getByText(/This draft changed or was cleared/).count(), 0)
  assert.equal(await next.locator('.routine-history li').count(), 1)
  await click(nav(next), 'Today')
  assert.equal(await button(recent(next), /Bluewater delivery/).count(), 0)
  assert.equal(saves, 1)
})
