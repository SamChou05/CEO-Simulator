// The real workspace, a disposable browser profile and checkout-bound mock reads.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Quick search opens exact pinned paths and verified lines above drafts and excerpts', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Catalog', '/fixture/catalog', 'main')
  const qa = { id: 'qa', name: 'Dee', cwd: '/fixture/isolated', branch: 'topic/qa', skin: 2, chat: [] }
  p.workers = [{ id: 'rio', name: 'Rio', role: 'Engineer', skin: 1, chat: [] }, qa]
  const other = makeProject('Billing', '/fixture/billing', 'main')
  const snapshot = { projects: [p, other], online: true, signedIn: true, models: [] }
  const assets = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1550, height: 890 } })
  page.setDefaultTimeout(5000)
  const errors = [],
    requests = []
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  const path = 'order cost:5'
  const citation = path + '#L2-L3'
  const original = 'first\nsource-only second\nsource-only third\nfourth\nfifth'
  let text = original,
    branch,
    missing = false,
    truncated = false
  await page.route('**/*', (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0"><div id="root"></div>',
      })
    if (pathname === '/api/state') return route.fulfill({ json: snapshot })
    if (pathname !== '/api/action') return route.fulfill({ status: 204 })
    const action = route.request().postDataJSON()
    requests.push(action)
    const worker = action.worker || ''
    if (action.project !== p.id || !['', qa.id].includes(worker)) errors.push('Wrong checkout')
    const checkoutId = (worker ? 'a' : 'b').repeat(43)
    const files = (missing ? ['order cost'] : ['order cost', path]).map((path) => ({ path }))
    if (action.type === 'listFiles')
      return route.fulfill({
        json: {
          result: {
            checkoutId,
            branch: branch || (worker ? qa.branch : p.branch),
            files,
            total: files.length,
            truncated: false,
          },
        },
      })
    if (!missing && action.type === 'readFile' && action.path === path && action.checkoutId === checkoutId)
      return route.fulfill({ json: { result: { path, text, size: text.length, binary: false, truncated } } })
    errors.push(action)
    return route.abort()
  })
  const mount = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((s) => {
      localStorage.setItem('relay:project', s.projects[0].id)
      localStorage.setItem('relay:view', 'map')
      localStorage.setItem('relay:prefs', JSON.stringify({ dock: true }))
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (state) => fn({ data: JSON.stringify(state) })
          window.publish(s)
        }
        close() {}
      }
    }, snapshot)
    await page.addStyleTag({ content: assets('.css') })
    await page.addScriptTag({ content: assets('.js') })
    await page.locator('.team-map').waitFor()
  }
  const publish = (s) => page.evaluate((v) => window.publish(v), s)
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Project files' })
  const dock = page.getByRole('region', { name: 'Project files', exact: true })
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  const option = (name) => page.getByRole('option', { name })
  const query = async (value = path) => {
    await page.keyboard.press('ControlOrMeta+k')
    await search.fill(value)
  }
  const verify = async () => {
    await button('Unpin lines', dialog).waitFor()
    assert.equal(await dialog.getByLabel('Start line').inputValue(), '2')
    assert.equal(await dialog.getByLabel('End line').inputValue(), '3')
  }
  const pin = async () => {
    await button(path, dialog).click()
    await button('Line 2', dialog).click()
    await button('Line 3', dialog).click({ modifiers: ['Shift'] })
    await button('Pin lines', dialog).press('Enter')
    await verify()
  }
  await mount()
  await page.keyboard.press('ControlOrMeta+Shift+e')
  await pin()
  await button('Pin file', dialog).click()
  await button('Open pinned lines ' + citation).click()
  await verify()
  await button('Add excerpt', dialog).click()
  await button('Review excerpts', dialog).waitFor()
  // A palette jump from an ordinary modal is reversible even on backdrop dismissal.
  await query(citation)
  await option(/Pinned lines/).click()
  await button('Back', dialog).waitFor()
  await verify()
  await page.mouse.click(5, 5)
  await button('Review excerpts', dialog).waitFor()
  await button('Dock files', dialog).click()
  await dock.waitFor()
  await button('Open Rio conversation', page.locator('.team-map')).click()
  const chat = page.getByRole('textbox', { name: 'Message Rio', exact: true })
  await chat.fill('Return to my unsent draft')
  const before = requests.length
  await query()
  const lines = option(/Pinned lines/)
  await lines.waitFor()
  assert.equal(requests.length, before)
  await lines.click()
  await verify()
  assert.equal(await dialog.getByLabel('Checkout').isDisabled(), true)
  await button('Back', dialog).click()
  await button('Review excerpts', dock).waitFor()
  assert.equal(await chat.inputValue(), 'Return to my unsent draft')
  await query()
  await option(/Pinned file$/i).click()
  await button('Line 2', dialog).waitFor()
  assert.equal(await dialog.getByLabel('Start line').count(), 0)
  await button('Back', dialog).click()
  await button('Review excerpts', dock).waitFor()
  const stored = await page.evaluate(() =>
    Object.entries(localStorage).filter(([key]) => key.startsWith('relay:files:')),
  )
  assert.equal(stored.length, 2)
  assert.doesNotMatch(JSON.stringify(stored), /source-only|fixture|main|checkoutId/)
  const [saved] = JSON.parse(stored.find(([key]) => key.includes(':lines:'))[1])
  assert.deepEqual(Object.keys(saved).sort(), ['end', 'hash', 'path', 'start'])
  assert.equal(saved.path, path)
  assert.match(saved.hash, /^[a-f0-9]{64}$/)

  await mount()
  await page.setViewportSize({ width: 390, height: 810 })
  await query(citation)
  await lines.waitFor()
  await search.press('Enter')
  await verify()
  await button('Close project files', dialog).click()
  for (const change of ['edit', 'truncated']) {
    // Even a same-length edit outside the selected lines invalidates the jump.
    text = change === 'edit' ? original.replace('first', 'FIRST') : original
    truncated = change === 'truncated'
    await query()
    await lines.click()
    await dialog.getByText(/file changed or the pin could not be verified/i).waitFor()
    await button('Line 2', dialog).waitFor()
    assert.equal(await dialog.getByLabel('Start line').count(), 0)
    await button('Close project files', dialog).click()
  }
  truncated = false
  branch = 'replacement'
  const prior = requests.length
  await query()
  await lines.click()
  await dialog.getByText(/pinned checkout changed/i).waitFor()
  assert.deepEqual(
    requests.slice(prior).map((r) => r.type),
    ['listFiles'],
  )
  await button('Close files', dialog).click()
  branch = undefined

  await page.setViewportSize({ width: 1420, height: 850 })
  await page.keyboard.press('ControlOrMeta+Shift+e')
  await dialog.getByLabel('Checkout').selectOption(qa.id)
  await button(path, dialog).waitFor()
  assert.equal(await button('Open pinned lines ' + citation).count(), 0)
  await pin()
  await button('Close project files', dialog).click()
  await query('pinned lines Dee')
  await lines.waitFor()
  await search.press('Enter')
  await verify()
  assert.equal(requests.at(-1).worker, qa.id)
  const count = requests.length
  const moved = { ...qa, cwd: '/fixture/another' }
  await publish({ ...snapshot, projects: [{ ...p, workers: [p.workers[0], moved] }, other] })
  await dialog.getByText(/pinned checkout changed/i).waitFor()
  await publish(snapshot)
  await button('Close project files', dialog).click()
  assert.equal(requests.length, count)
  for (const stale of [
    { ...p, workers: [...p.workers, { ...qa }] },
    { ...p, cwd: '/fixture/new-root' },
  ]) {
    await query('pinned lines Dee')
    await lines.waitFor()
    await publish({ ...snapshot, projects: [stale, other] })
    await lines.waitFor({ state: 'hidden' })
    await search.press('Enter')
    await search.waitFor()
    assert.equal(requests.length, count)
    await page.keyboard.press('Escape')
    await publish(snapshot)
  }

  missing = true
  await page.keyboard.press('ControlOrMeta+Shift+e')
  const savedLines = button('Open pinned lines ' + citation)
  await savedLines.waitFor()
  assert.ok(await savedLines.isDisabled())
  await button('Unpin lines ' + citation).click()
  await button('Unpin ' + path).click()
  assert.equal(await savedLines.count(), 0)
  assert.equal(requests.length, count + 1)
})
