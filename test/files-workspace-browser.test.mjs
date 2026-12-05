// Full offline workspace. Explicit list and read responses only, no provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Files stays beside the Map and a draft chat, keeps the same selection and never changes checkout', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const p = makeProject('Catalog', '/fixture/catalog', 'main')
  p.id = 'catalog'
  p.workers = [{ id: 'rio', name: 'Rio', role: 'Engineer', skin: 1, chat: [] }]
  const other = makeProject('Billing', '/fixture/billing', 'main')
  const snapshot = { projects: [p, other], online: true, signedIn: true, models: [] }
  const assets = await workspaceBundle({ production: true, fonts: true })
  const desktop = { width: 1650, height: 910 }
  const page = await browser.newPage({ offline: true, viewport: desktop })
  page.setDefaultTimeout(4500)
  const errors = [],
    requests = []
  page.on('pageerror', (e) => errors.push(e.message))
  const path = 'pricing.ts'
  const text = 'const cents = 245\nexport function price() { return cents / 100 }\n// omitted'
  const checkoutId = 'a'.repeat(43)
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
    if (action.project !== p.id || action.worker) errors.push('Unexpected checkout')
    if (action.type === 'listFiles')
      return route.fulfill({
        json: {
          result: {
            checkoutId,
            branch: 'main',
            files: [{ path, untracked: false }],
            total: 1,
            truncated: false,
          },
        },
      })
    if (action.type === 'readFile' && action.path === path && action.checkoutId === checkoutId)
      return route.fulfill({
        json: { result: { path, text, size: text.length, binary: false, truncated: false } },
      })
    errors.push(action.type)
    return route.abort()
  })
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
  const button = (name, root = page) => root.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const files = page.getByRole('region', { name: 'Project files', exact: true })
  const map = page.locator('.team-map')
  const divider = page.getByRole('separator', { name: 'Resize files' })
  const opened = async () => page.evaluate(() => window.prior === document.querySelector('.files-view'))
  await button('Project tools').click()
  await dialog.getByRole('button', { name: /^Files\b/ }).click()
  await button(path, dialog).click()
  await button('Line 1', dialog).click()
  await button('Line 2', dialog).click({ modifiers: ['Shift'] })
  await page.evaluate(() => {
    window.prior = document.querySelector('.files-view')
  })
  await button('Dock files', dialog).click()
  await files.waitFor()
  await button('New task', files).waitFor()
  assert.ok(await opened())
  const initial = Number(await divider.getAttribute('aria-valuenow'))
  await divider.press('ArrowLeft')
  assert.ok(Number(await divider.getAttribute('aria-valuenow')) > initial)
  await button('Move files left').click()
  assert.ok((await files.boundingBox()).x < (await map.boundingBox()).x)
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  const chatSide = page.getByRole('combobox', { name: 'Chat and brief side' })
  await chatSide.selectOption('left')
  await page.getByRole('textbox', { name: 'Layout name' }).fill('Code on the left')
  await button('Save layout').click()
  await button('Restore layout Code on the left').waitFor()
  await chatSide.selectOption('right')
  await button('Close settings').click()
  await button('Move files right').click()
  assert.ok((await files.boundingBox()).x > (await map.boundingBox()).x)
  await button('Open Rio conversation', map).click()
  const chat = page.getByRole('textbox', { name: 'Message Rio', exact: true })
  await chat.fill('Keep my draft while reading code.')
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  await search.fill('Code on the left')
  await page.getByRole('option', { name: /Code on the left.*Saved layout/ }).waitFor()
  await search.press('Enter')
  await button('Move files right').waitFor()
  assert.ok((await files.boundingBox()).x < (await map.boundingBox()).x)
  const conversation = await page.locator('.drawer.docked').boundingBox()
  assert.equal(conversation.x + conversation.width, (await page.locator('.files-docked').boundingBox()).x)
  assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  assert.ok(await opened())
  await chat.press('ControlOrMeta+f')
  assert.ok(await files.isVisible())
  assert.equal(await files.getByRole('searchbox').count(), 0)
  await chat.focus()
  await button('New task', files).click()
  const evidence = dialog.locator('[name=evidence]')
  await evidence.waitFor()
  assert.match(await evidence.inputValue(), /pricing\.ts#L1-L2/)
  assert.match(await evidence.inputValue(), /return cents/)
  assert.doesNotMatch(await evidence.inputValue(), /omitted/)
  await button('Back', dialog).click()
  await files.waitFor()
  assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  assert.ok(await opened())
  await button('Undock files').click()
  await dialog.getByRole('button', { name: 'Dock files' }).waitFor()
  assert.ok(await opened())
  await button('Dock files', dialog).click()
  await files.waitFor()
  assert.ok(await opened())
  const browse = 'ControlOrMeta+Shift+e'
  const pinnedDialog = page.getByRole('dialog', { name: 'Project files' })
  const retained = async (root) => {
    await button('Review excerpts', root).waitFor()
    assert.equal(await page.locator('.files-view').count(), 1)
    assert.ok(await opened())
  }
  // A visible dock owns shortcuts only when focused. Browse files should
  // move focus there without replacing the chat or launching a second read.
  await chat.press(browse)
  await files.locator('.files-view:focus').waitFor()
  await page.keyboard.press('ControlOrMeta+f')
  await files.locator('[aria-label="Find in file"]:focus').waitFor()
  await button('Add excerpt', files).click()
  await retained(files)
  assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  await chat.press('ControlOrMeta+k')
  await search.fill('Browse files')
  await page.getByRole('option', { name: /Browse files/ }).waitFor()
  await search.press('Enter')
  await files.locator('.files-view:focus').waitFor()
  await retained(files)
  const laptop = { width: 1280, height: 720 }
  await page.setViewportSize(laptop)
  await button('Open pinned files').waitFor()
  assert.equal(await files.count(), 0)
  assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  await button('Open pinned files').click()
  await retained(pinnedDialog)
  await button('Back', pinnedDialog).click()
  await button('Open pinned files').waitFor()
  await chat.press(browse)
  await retained(pinnedDialog)
  await page.keyboard.press('ControlOrMeta+f')
  await pinnedDialog.locator('[aria-label="Find in file"]:focus').waitFor()
  await page.keyboard.press('Escape')
  await button('Open pinned files').waitFor()
  assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  // A modal chat can cover a fitting pane. A phone cannot fit one at all.
  // In either case we should be able to read and return to the same chat.
  for (const width of [1050, 390]) {
    await page.setViewportSize({ width, height: 760 })
    await page.locator('.panel-thread .modal[aria-modal="true"]').waitFor()
    if (width === 1050) await page.locator('.files-docked .files-view').waitFor()
    await chat.press(browse)
    await retained(pinnedDialog)
    await button('Close project files', pinnedDialog).click()
    await chat.waitFor()
    assert.equal(await chat.inputValue(), 'Keep my draft while reading code.')
  }
  // Only an explicit undock detaches the pin. The open dialog stays intact.
  await page.setViewportSize(laptop)
  // Returning to the laptop also restores the original desktop sidebar.
  await button('Hide sidebar').waitFor()
  await button('Open pinned files').click()
  await retained(pinnedDialog)
  await button('Undock files', pinnedDialog).click()
  await button('Dock files', pinnedDialog).waitFor()
  await retained(pinnedDialog)
  await button('Dock files', pinnedDialog).click()
  await button('Open pinned files').waitFor()
  await page.setViewportSize(desktop)
  await retained(files)
  await page.locator('.project-name').filter({ hasText: 'Billing' }).click()
  await files.waitFor({ state: 'hidden' })
  assert.equal(await page.getByText('const cents = 245').first().isVisible(), false)
  await page.locator('.project-name').filter({ hasText: 'Catalog' }).click()
  await retained(files)
  assert.deepEqual(
    requests.map((r) => r.type),
    ['listFiles', 'readFile', 'readFile', 'readFile'],
  )
  // A changed checkout invalidates the borrowed frame as well as the pin.
  await page.setViewportSize({ width: 900, height: 520 })
  await button('Open pinned files').click()
  await retained(pinnedDialog)
  p.cwd = '/fixture/replacement'
  await page.evaluate((s) => window.publish(s), snapshot)
  await pinnedDialog.waitFor({ state: 'hidden' })
  assert.equal(await page.locator('.files-view').count(), 0)
  assert.equal(requests.length, 4)
  // With no pin, the normal shortcut still opens above the current thread.
  await page.setViewportSize(desktop)
  await button('Open Rio conversation', map).click()
  await chat.fill('Untouched by the Files shortcut.')
  await chat.press(browse)
  await button(path, pinnedDialog).waitFor()
  await button('Back', pinnedDialog).click()
  await chat.waitFor()
  assert.equal(await chat.inputValue(), 'Untouched by the Files shortcut.')
  assert.equal(requests.length, 5)
  assert.equal(requests.at(-1).type, 'listFiles')
  assert.deepEqual(errors, [])
})
