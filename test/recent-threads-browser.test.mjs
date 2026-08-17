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

async function workspace(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for recent threads')
  }
  t.after(() => browser.close())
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
    const page = await workspace(t)
    if (!page) return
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

test('only the project owning the open thread highlights its agent', { timeout: 20_000 }, async (t) => {
  const page = await workspace(t)
  if (!page) return
  const projects = [project('Atlas'), project('Harbor')]
  const publish = () => page.evaluate((data) => window.publish(data), projects)
  const row = (name) => page.locator('.side-project').filter({ hasText: name })
  const active = async (name) => {
    const expected = name ? [name] : []
    const highlighted = (selector) =>
      page
        .locator('.side-project')
        .filter({ has: page.locator(selector) })
        .locator('.project-name')
        .allTextContents()
    assert.deepEqual(await highlighted('.agent-link.active'), expected)
    assert.deepEqual(await highlighted('.agent-main[aria-current="true"]'), expected)
  }
  const thread = async (name) => {
    await page
      .getByRole('dialog', { name: 'Thread with Morgan' })
      .getByText('Private reply for ' + name, { exact: true })
      .waitFor()
    await active(name)
  }
  const unread = page.locator('.thread-item').getByTitle('New reply')
  await page.waitForFunction(() => !!window.publish)
  await publish()
  await page.getByTitle('List', { exact: true }).click()
  await page.locator('.thread-item').waitFor()
  // Both completions use the same reply ID. Reading Atlas must leave Harbor unread.
  for (const p of projects)
    p.events = [{ id: 'done', kind: 'reply', worker: 'qa', ref: 'reply', text: 'Completed', at: 101 }]
  await publish()
  await unread.waitFor()
  await row('Atlas').locator('.agent-main').click()
  await thread('Atlas')
  await unread.waitFor({ state: 'detached' })
  await row('Harbor').locator('.project-name').click()
  await unread.waitFor()
  await row('Atlas').locator('.project-name').click()
  await unread.waitFor({ state: 'detached' })

  // Cancelling Quick Open returns to the exact menu trigger.
  const trigger = row('Harbor').getByRole('button', { name: 'Options for agent Morgan' })
  await trigger.click()
  await page.keyboard.press('Control+k')
  const search = page.getByRole('dialog', { name: 'Quick search' })
  await search.waitFor()
  await page.keyboard.press('Escape')
  await search.waitFor({ state: 'detached' })
  assert.ok(await trigger.evaluate((el) => document.activeElement === el))

  // A drag preview belongs to one project, even when IDs collide.
  const atlas = projects[0]
  atlas.workers.push({ ...atlas.workers[0], id: 'ops', name: 'Ops', chat: [] })
  await publish()
  const sibling = row('Atlas').locator('.agent-link').filter({ hasText: 'Ops' })
  const target = row('Atlas').locator('.agent-link').filter({ hasText: 'Morgan' })
  const dataTransfer = await page.evaluateHandle(() => new DataTransfer())
  await sibling.dispatchEvent('dragstart', { dataTransfer })
  await target.dispatchEvent('dragover', { dataTransfer })
  await row('Atlas').locator('.agent-link.reorder').waitFor()
  assert.equal(await page.locator('.agent-link.reorder').count(), 1)
  await row('Harbor').locator('.agent-link').dispatchEvent('dragover', { dataTransfer })
  await page.locator('.agent-link.reorder').waitFor({ state: 'detached' })
  await sibling.dispatchEvent('dragend', { dataTransfer })
  atlas.workers.pop()
  await publish()
  await sibling.waitFor({ state: 'detached' })

  // A global page can open Harbor directly from an Atlas workspace.
  await page.locator('aside nav').getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('heading', { level: 1, name: 'Tasks', exact: true }).waitFor()
  await row('Harbor').locator('.agent-main').click()
  await thread('Harbor')

  const actions = []
  await page.route('**/api/action', (route) => {
    const { type, project, worker } = route.request().postDataJSON()
    actions.push([type, project, worker])
    return route.fulfill({ json: { result: true } })
  })
  await page.route('**/api/state', (route) => route.fulfill({ json: { projects } }))
  await page.getByTitle('Thread options').click()
  const refreshed = page.waitForResponse('**/api/state')
  await page.getByRole('button', { name: 'Pause agent queue' }).click()
  await refreshed
  assert.deepEqual(actions, [['pauseWorker', 'harbor', 'qa']])

  await page.keyboard.press('Control+Shift+1')
  await thread('Atlas')
  await row('Atlas').locator('.agent-main').click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  await page.keyboard.press('Control+k')
  await page.getByRole('button', { name: 'Recent threads', exact: true }).click()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await thread('Harbor')
  assert.equal(await page.locator('.side-popup').count(), 0)
  await page.keyboard.press('Control+,')
  await page.getByRole('dialog', { name: 'Settings' }).waitFor()
  assert.equal(await page.locator('.side-project .agent-main').count(), 2)
  await active()
})

test(
  'a refreshed agent or chat match never transfers Enter to a namesake',
  { timeout: 20_000 },
  async (t) => {
    const page = await workspace(t)
    if (!page) return
    await page.setViewportSize({ width: 390, height: 844 })
    const atlas = project('Atlas')
    const harbor = project('Harbor')
    atlas.name = harbor.name = 'Workspace'
    const publish = () => page.evaluate((rows) => window.publish(rows), [atlas, harbor])
    const press = (key) => page.keyboard.press(key)
    const search = page.getByRole('dialog', { name: 'Quick search' })
    const selected = search.getByRole('option', { selected: true })
    const chooseAgain = async (name) => {
      await search
        .getByRole('status')
        .filter({ hasText: /choose/i })
        .waitFor()
      assert.equal(await selected.count(), 0)
      await press('Enter')
      await search.waitFor()
      await press('ArrowDown')
      await press('Enter')
      await page
        .getByRole('dialog', { name: 'Thread with Morgan' })
        .getByText('Private reply for ' + name, { exact: true })
        .waitFor()
      await press('Escape')
    }

    await page.waitForFunction(() => !!window.publish)
    await publish()
    await page.locator('header h1').waitFor()
    await press('Control+k')
    await search.getByRole('button', { name: 'Agents', exact: true }).click()
    await selected.filter({ hasText: 'Workspace · atlas' }).waitFor()
    await press('ArrowDown')
    await selected.filter({ hasText: 'Workspace · harbor' }).waitFor()
    harbor.workers[0].archived = true
    await publish()
    await chooseAgain('Atlas')

    // Pin the first result too, even before the user presses an arrow key.
    harbor.workers[0].archived = false
    await publish()
    await press('Control+k')
    await search.getByRole('button', { name: 'Messages', exact: true }).click()
    await search.getByRole('combobox').fill('Private reply')
    await selected.filter({ hasText: 'Workspace · atlas' }).waitFor()
    atlas.workers[0].chat = []
    await publish()
    await chooseAgain('Harbor')
  },
)

test('decisions sharing an ID notify and open independently by project', { timeout: 20_000 }, async (t) => {
  const page = await workspace(t)
  if (!page) return
  await page.waitForFunction(() => !!window.publish)
  await page.evaluate(() => {
    window.notices = []
    window.Notification = class {
      static permission = 'granted'
      constructor(title, { tag }) {
        this.tag = tag
        window.notices.push(this)
      }
      close() {}
    }
    window.focus = () => {}
    localStorage.setItem('relay:alerts', 'on')
  })
  const projects = [project('Atlas'), project('Harbor')]
  const publish = () => page.evaluate((rows) => window.publish(rows), projects)
  await publish()
  await page.waitForFunction(() => document.title === 'Atlas · Relay')
  for (const [index, p] of projects.entries()) {
    p.issues.push({ id: 'decision', kind: 'question', worker: 'qa', title: 'Confirm ' + p.name, at: 101 })
    await publish()
    await page.waitForFunction((count) => window.notices.length === count, index + 1)
  }
  const tags = await page.evaluate(() => window.notices.map((n) => n.tag))
  assert.notEqual(tags[0], tags[1])
  await page.evaluate(() => window.notices[1].onclick())
  await page
    .getByRole('dialog', { name: 'Review decision' })
    .getByRole('heading', { name: 'Confirm Harbor' })
    .waitFor()
})
