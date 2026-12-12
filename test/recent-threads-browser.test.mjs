import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'

// IDs and names collide. Only the project and actual conversation identify the thread.
function project(name, demo = false) {
  const chat = [{ id: 'reply', role: 'agent', text: 'Private reply for ' + name, at: 100 }]
  return {
    id: name.toLowerCase(),
    name,
    demo,
    branch: 'main',
    workers: [{ id: 'qa', name: 'Morgan', role: 'Engineer', skin: 1, chat }],
    tasks: [],
    messages: [],
    issues: [],
    events: [],
    notes: [],
    brief: { goals: '', constraints: '', conventions: '' },
  }
}

async function workspace(t, browser) {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'dataurl' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const context = await browser.newContext({
    offline: true,
    serviceWorkers: 'block',
    viewport: { width: 1360, height: 850 },
  })
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  context.on('page', (page) => page.on('pageerror', (error) => errors.push(error.message)))
  const origin = 'https://relay.invalid/'
  await context.route('**/*', (route) => {
    const url = route.request().url()
    if (url === origin)
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/app.css"><body><div id="root"></div><script src="/app.js"></script>',
      })
    if (url === origin + 'app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
    if (url === origin + 'app.js')
      return route.fulfill({ contentType: 'application/javascript', body: output('.js') })
    if (url === origin + 'relay.svg') return route.fulfill({ status: 204 })
    errors.push(url)
    return route.abort()
  })
  await context.addInitScript(() => {
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (projects) =>
          handler({ data: JSON.stringify({ online: true, signedIn: true, projects }) })
      }
      close() {}
    }
  })
  context.setDefaultTimeout(4000)
  const page = await context.newPage()
  await page.goto(origin)
  return page
}

test(
  'recent threads follow foreground visits and exact projects across reloads and live updates',
  { timeout: 25_000 },
  async (t) => {
    let browser
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium for recent threads')
    }
    t.after(() => browser.close())
    const page = await workspace(t, browser)
    const atlas = project('Atlas')
    const harbor = project('Harbor')
    const beacon = project('Beacon')
    const demo = project('Garden', true)
    const projects = [atlas, harbor, beacon, demo]
    const publish = async (rows = projects, tab = page) => {
      await tab.waitForFunction(() => !!window.publish)
      await tab.evaluate((data) => window.publish(data), rows)
      await tab.locator('header h1').waitFor()
    }
    const search = page.getByRole('dialog', { name: 'Quick search' })
    const options = search.getByRole('option')
    const thread = page.getByRole('dialog', { name: 'Thread with Morgan' })
    const press = (key) => page.keyboard.press(key)
    const open = async (filter, tab = page) => {
      await tab.keyboard.press('Control+k')
      await tab
        .getByRole('dialog', { name: 'Quick search' })
        .getByRole('button', { name: filter, exact: true })
        .click()
    }
    const expectThread = async ({ name }) => {
      await thread.getByText('Private reply for ' + name, { exact: true }).waitFor()
      await page.waitForFunction((title) => document.title === title, name + ' · Relay')
    }
    const visit = async (p) => {
      await open('Agents')
      await options.filter({ hasText: p.name }).click()
      await expectThread(p)
    }
    const hide = (hidden) =>
      page.evaluate((value) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value })
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          value: value ? 'hidden' : 'visible',
        })
        document.dispatchEvent(new Event('visibilitychange'))
      }, hidden)
    const recent = 'Recent threads'
    const shortcut = 'Control+Shift+1'
    const key = 'relay:recent-threads:v1'

    await publish()
    await hide(true)
    await visit(beacon)
    // A hidden tab becomes visible with a different panel covering the thread.
    await thread.getByTitle('New task', { exact: true }).click()
    await thread.waitFor({ state: 'hidden' })
    await hide(false)
    await open(recent)
    assert.equal(await options.count(), 0)
    await press('Escape')
    await visit(atlas)
    await visit(harbor)
    await open(recent)
    assert.equal(await options.count(), 2)
    assert.match(await options.first().innerText(), /Harbor/)
    assert.match(await options.first().innerText(), /Current/)
    assert.match(await options.last().innerText(), /Atlas/)
    await press('ArrowDown')
    await press('Enter')
    await expectThread(atlas)
    const composer = thread.getByLabel('Message Morgan', { exact: true })
    await composer.fill('Unsent Atlas draft')
    await open('All')
    await press('ArrowDown')
    await search.getByRole('option', { selected: true }).filter({ hasText: 'Add agent' }).waitFor()
    await press('Escape')
    await composer.evaluate((el) => {
      if (document.activeElement !== el) throw Error('Composer lost focus')
    })
    await press(shortcut)
    await expectThread(harbor)
    assert.equal(await composer.inputValue(), '')
    await open('Commands')
    await options.filter({ hasText: 'Last other thread' }).click()
    await expectThread(atlas)
    assert.equal(await composer.inputValue(), 'Unsent Atlas draft')
    const saved = await page.evaluate(
      (id) => [JSON.parse(sessionStorage.getItem(id)), localStorage.getItem(id)],
      key,
    )
    assert.deepEqual(saved, [
      [
        { project: 'atlas', worker: 'qa', demo: false },
        { project: 'harbor', worker: 'qa', demo: false },
      ],
      null,
    ])

    // Another tab sees the same workspace but has no visits. The original survives a reload.
    const fresh = await page.context().newPage()
    await fresh.goto(page.url())
    await publish(projects, fresh)
    await open(recent, fresh)
    assert.equal(await fresh.getByRole('option').count(), 0)
    await fresh.close()
    await press('Escape')
    await thread.waitFor({ state: 'hidden' })
    await press(shortcut)
    await expectThread(atlas)
    await press('Control+,')
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Shortcuts' }).click()
    const binding = settings.getByRole('button', { name: 'Change shortcut for Last other thread' })
    await binding.click()
    const custom = 'Control+Shift+2'
    await press(custom)
    assert.match(await binding.innerText(), /2/)
    await press('Escape')

    await page.setViewportSize({ width: 390, height: 844 })
    await page.reload()
    await publish()
    await press(shortcut)
    assert.equal(await thread.count(), 0)
    await press(custom)
    await expectThread(atlas)
    await open(recent)
    await page.evaluate(() => document.fonts.ready)
    for (const width of [320, 390]) {
      await page.setViewportSize({ width, height: 844 })
      const clipped = await search.evaluate((el) =>
        Array.from(el.querySelectorAll('button[aria-pressed], [role=listbox], [role=option] [title]'))
          .filter((node) => {
            const rect = node.getBoundingClientRect()
            return (
              !rect.width ||
              rect.left < 0 ||
              rect.right > innerWidth ||
              node.scrollWidth > node.clientWidth + 1
            )
          })
          .map((node) => node.textContent),
      )
      assert.deepEqual(clipped, [], 'Clipped filters or recent threads at ' + width)
    }
    await search.getByRole('combobox').fill('private reply')
    await options.first().waitFor({ state: 'detached' })
    await search.getByRole('combobox').fill('harbor morgan')
    await options.filter({ hasText: 'Atlas' }).waitFor({ state: 'detached' })
    assert.equal(await options.count(), 1)
    await options.filter({ hasText: 'Harbor' }).click()
    await expectThread(harbor)
    await visit(demo)
    await open(recent)
    assert.equal(await options.count(), 1)
    assert.match(await options.first().innerText(), /Garden/)
    await press('Escape')
    await visit(beacon)
    await visit(atlas)

    // A live refresh can leave the command available but change its destination.
    await open('Commands')
    await search.getByRole('combobox').fill('last other thread')
    await search.getByRole('option', { selected: true }).filter({ hasText: 'Beacon' }).waitFor()
    await publish([atlas, harbor, demo])
    await options.filter({ hasText: 'Harbor' }).waitFor()
    assert.equal(await search.getByRole('option', { selected: true }).count(), 0)
    await press('Enter')
    await search.waitFor()
    await press('Escape')

    // A refreshed snapshot must not transfer keyboard intent to the next valid row.
    await open(recent)
    await press('ArrowDown')
    await search.getByRole('option', { selected: true }).filter({ hasText: 'Harbor' }).waitFor()
    harbor.workers[0].archived = true
    await publish()
    await search
      .getByRole('status')
      .filter({ hasText: /choose/i })
      .waitFor()
    assert.equal(await options.filter({ hasText: 'Harbor' }).count(), 0)
    await press('Enter')
    await search.waitFor()
    assert.equal(await options.count(), 1)
    await publish([beacon, demo])
    await options.first().waitFor({ state: 'detached' })
    assert.equal(await options.count(), 0)

    // A denied sessionStorage getter must leave the in-memory switcher usable.
    await page.addInitScript(() =>
      Object.defineProperty(window, 'sessionStorage', {
        get() {
          throw new Error('Storage unavailable')
        },
      }),
    )
    await page.reload()
    await publish()
    await visit(atlas)
    await visit(beacon)
    await page.evaluate(() => {
      const save = Storage.prototype.setItem
      Storage.prototype.setItem = function (key, value) {
        if (key === 'relay:project') throw new DOMException('Quota exceeded', 'QuotaExceededError')
        return save.call(this, key, value)
      }
    })
    await press(custom)
    await expectThread(atlas)

    // An existing shortcut override must win over the new default.
    await page.evaluate(() => {
      localStorage.setItem('relay:prefs', JSON.stringify({ keys: { task: 'mod+shift+1' } }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
    })
    await open('Commands')
    const command = options.filter({ hasText: 'Last other thread' })
    await command.waitFor()
    assert.equal(await command.locator('kbd').count(), 0)
    assert.match(await options.filter({ hasText: 'New task' }).locator('kbd').innerText(), /1/)
    await press('Escape')
    await press(shortcut)
    await page.getByRole('dialog', { name: 'New task' }).waitFor()
  },
)
