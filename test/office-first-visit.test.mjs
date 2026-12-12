import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'
import { makeProject } from '../server/store.mjs'

// Use the actual entry point and Orbit seed, but serve every asset, snapshot
// and action from memory. Opening a project never touches a checkout here.
async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for browser tests')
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
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text
  const errors = []
  t.after(() => assert.deepEqual(errors, []))
  return async (width, projects, runtime = { online: true, signedIn: true }) => {
    const page = await browser.newPage({
      offline: true,
      viewport: { width, height: width < 700 ? 844 : 900 },
      hasTouch: width < 700,
    })
    page.setDefaultTimeout(4000)
    page.on('pageerror', (e) => errors.push(e.message))
    const snapshot = () => ({ projects, ...runtime })
    const actions = []
    await page.route('**/*', (route) => {
      const request = route.request()
      const path = new URL(request.url()).pathname
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html',
          body:
            '<!doctype html><style>' +
            output('.css') +
            '</style><div id="root"></div><script src="/app.js"></script>',
        })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/api/cwd') return route.fulfill({ json: { cwd: '/fixture' } })
      if (path === '/api/state') return route.fulfill({ json: snapshot() })
      if (path === '/api/action') {
        const a = request.postDataJSON()
        actions.push(a.type)
        if (a.type === 'reconnect') return route.fulfill({ json: { result: null } })
        if (a.type === 'open') {
          const p = makeProject('Garden', a.cwd, 'main')
          projects.push(p)
          return route.fulfill({ json: { result: p.id } })
        }
        if (a.type === 'worker') {
          const p = projects.find((p) => p.id === a.project)
          p.workers.push({ id: a.key, name: a.name, role: a.role, skin: a.skin, chat: [] })
          return route.fulfill({ json: { result: a.key } })
        }
      }
      errors.push(path)
      return route.abort()
    })
    await page.addInitScript(() => {
      window.EventSource = class {
        constructor() {
          window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
        }
        close() {}
      }
    })
    const publish = async () => {
      await page.waitForFunction(() => !!window.publish)
      await page.evaluate((data) => window.publish(data), snapshot())
      await page.locator('header h1').waitFor()
      await page.evaluate(() => document.fonts.ready)
    }
    await page.goto('https://relay.invalid/')
    await publish()
    const title = (name) => page.getByTitle(name, { exact: true })
    const sidebar = async () => {
      if (!(await page.locator('.sidebar').isVisible())) await title('Show sidebar').press('Enter')
    }
    return { page, actions, title, sidebar, publish }
  }
}

test('first visit fits the phone Office, identifies the Inbox scope and retires submitted agent forms', async (t) => {
  const open = await fixture(t)
  if (!open) return
  await t.test('the default Office keeps both the blocked and waiting workers reachable', async () => {
    const { page, title, actions } = await open(390, [demo()])
    await page.locator('header').getByText('Demo', { exact: true }).waitFor()
    await title('Office').press('Enter')
    const fit = title('Fit to view')
    await page.locator('.office[data-fit]').waitFor()
    for (const [width, height] of [
      [390, 844],
      [320, 568],
      [375, 812],
      [430, 932],
    ]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      assert.equal(await fit.getAttribute('aria-pressed'), 'true')
      const desks = page.locator('.worker-tag')
      assert.equal(await desks.count(), 5)
      const hidden = await page.locator('.worker-tag,.thought,.route').evaluateAll((items) =>
        items
          .filter((el) => {
            const box = el.getBoundingClientRect()
            const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
            return box.left < 0 || box.right > innerWidth || box.bottom > innerHeight || !el.contains(hit)
          })
          .map((el) => el.title || el.innerText),
      )
      assert.deepEqual(hidden, [], width + 'px')
      if (width === 390) {
        const labels = page.locator('.worker-tag > span')
        assert.equal(await labels.count(), 5)
        assert.ok(await labels.evaluateAll((items) => items.every((el) => el.clientWidth >= el.scrollWidth)))
      }
    }
    await page.getByRole('button', { name: /Bolt · Review/ }).press('Enter')
    const dialog = page.getByRole('dialog')
    await dialog
      .getByText(/Orbit · Demo/)
      .first()
      .waitFor()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /Pip · Waiting for Bolt/ }).press('Enter')
    await dialog.getByText('How long should sessions last?', { exact: true }).first().waitFor()
    await page.keyboard.press('Escape')
    await title('Zoom in').click()
    await title('List').click()
    await title('Office').click()
    assert.equal(await fit.getAttribute('aria-pressed'), 'false')
    await fit.click()
    assert.equal(await fit.getAttribute('aria-pressed'), 'true')
    assert.deepEqual(actions, [])
  })

  for (const width of [390, 1440]) {
    await t.test('switching to the demo keeps repository decisions distinct at ' + width + 'px', async () => {
      const repo = makeProject('Catalog Service', '/fixture/catalog', 'main')
      repo.workers.push({
        id: 'vega',
        name: 'Vega',
        role: 'QA',
        skin: 1,
        chat: [],
        branch: 'catalog-check',
        cwd: '/fixture/check',
      })
      repo.issues.push({
        id: 'ask',
        kind: 'permission',
        worker: 'vega',
        title: 'Allow a local check?',
        reason: 'Review migration',
        at: Date.now(),
      })
      const { page, sidebar, title, actions, publish } = await open(width, [demo(), repo])
      const heading = page.locator('header h1')
      assert.equal(await heading.textContent(), repo.name)
      await sidebar()
      await page.locator('.project-name').filter({ hasText: 'Orbit' }).press('Enter')
      await page.reload()
      await publish()
      assert.equal(await heading.textContent(), 'Orbit')
      await page.locator('header').getByText('Demo', { exact: true }).waitFor()
      const inbox =
        width === 390
          ? title('Open inbox')
          : page.locator('nav').getByRole('button', { name: /Repository inbox/ })
      assert.match(await inbox.innerText(), /Repo(sitory)? inbox\s*1/)
      assert.match(await inbox.getAttribute('aria-description'), /repositories/)
      await inbox.press('Enter')
      const rows = page.locator('.decision-row')
      assert.equal(await rows.count(), 1)
      assert.match(await rows.innerText(), /Catalog Service/)
      await rows.press('Enter')
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('button', { name: 'Allow once' }).waitFor()
      assert.match(await dialog.innerText(), /Catalog Service · catalog-check/)
      assert.match(await dialog.innerText(), /\/fixture\/check/)
      await page.keyboard.press('Escape')
      assert.deepEqual(actions, [])
    })
  }

  await t.test('opening the first agent replaces the submitted creation form', async () => {
    const { page, sidebar, actions } = await open(390, [demo()])
    const dialog = page.getByRole('dialog')
    await sidebar()
    await page.locator('.side-bottom').getByRole('button', { name: 'Open repository' }).press('Enter')
    await dialog.getByPlaceholder('~/Projects/my-app').fill('/fixture/garden')
    await dialog.getByRole('button', { name: 'Open repository' }).press('Enter')
    await page.locator('.empty-office').getByRole('button', { name: 'Add agent' }).press('Enter')
    await dialog.getByLabel('Agent name').fill('Devon')
    await dialog.getByLabel('Role or purpose').fill('Developer')
    await dialog.getByRole('button', { name: 'Create agent' }).press('Enter')
    const composer = dialog.getByLabel('Message Devon')
    await composer.waitFor()
    assert.equal(await composer.evaluate((el) => el === document.activeElement), true)
    assert.equal(await dialog.getByRole('button', { name: 'Back', exact: true }).count(), 0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
    const desk = page.getByRole('button', { name: 'Open Devon · Developer' })
    assert.equal(await desk.evaluate((el) => el === document.activeElement), true)
    assert.deepEqual(actions, ['open', 'worker'])
  })
})

test('Office pairs desks only on request and opens the existing draft for review', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const trigger = 'Draft a message between agents'
  for (const width of [390, 1366]) {
    await t.test('desk messaging at ' + width, async () => {
      const p = demo()
      const { page, title, actions, publish } = await open(width, [p])
      const touch = width === 390
      const button = (name) => page.getByRole('button', { name })
      const activate = (el) => (touch ? el.tap() : el.press('Enter'))
      const escape = () => page.keyboard.press('Escape')
      const draft = title(trigger)
      if (touch) await title('Office').tap()
      await activate(draft)
      if (!touch) {
        assert.equal(
          await button(/^Choose sender Atlas/).evaluate((el) => el === document.activeElement),
          true,
        )
        await page.keyboard.press('Enter')
        await escape()
        assert.equal(await draft.evaluate((el) => el === document.activeElement), true)
        await activate(draft)
      }
      await activate(button(/^Choose sender Fern/))
      await activate(button(/^Change sender Fern/))
      await activate(button(/^Choose sender Fern/))
      assert.equal(await button(/^Change sender Fern/).getAttribute('aria-pressed'), 'true')

      // A roster reorder must not redirect the selected sender or recipient.
      p.workers.reverse()
      await publish()
      await activate(button(/^Choose recipient Pip/))
      const dialog = page.getByRole('dialog', { name: 'New message' })
      const recipient = dialog.getByRole('combobox', { name: 'To', exact: true })
      await recipient.waitFor()
      assert.equal(await recipient.inputValue(), 'Pip')
      assert.equal(await dialog.getByRole('combobox', { name: 'From' }).inputValue(), 'Fern')
      await dialog.getByRole('textbox', { name: 'Message', exact: true }).fill('Ask about coverage')
      await activate(dialog.getByRole('button', { name: 'Question', exact: true }))
      await dialog.getByText(/Question source/).waitFor()
      await activate(dialog.getByRole('button', { name: 'Handoff', exact: true }))
      await dialog.getByLabel('Remaining work').waitFor()
      const pip = p.workers.find((w) => w.id === 'Pip')
      pip.archived = true
      await publish()
      await dialog.getByText('Choose an available recipient.').waitFor()
      assert.ok(await dialog.getByRole('button', { name: 'Send handoff' }).isDisabled())
      await escape()
      await draft.waitFor()

      // Pending decisions stay directly actionable during selection.
      await activate(draft)
      await activate(button(/^Choose sender Fern/))
      await activate(button(/^Bolt · Review/))
      await page.getByRole('dialog', { name: 'Review decision' }).waitFor()
      await escape()
      await draft.waitFor()
      await activate(draft)
      await activate(button(/^Choose sender Fern/))
      p.workers.find((w) => w.id === 'Fern').archived = true
      await publish()
      await draft.waitFor()
      await activate(button(/^Open Nova/))
      await page.getByRole('dialog', { name: 'Thread with Nova' }).waitFor()
      assert.deepEqual(actions, [])
    })
  }
  await t.test('selection clears on project change even with matching thread IDs', async () => {
    const p = demo()
    const live = makeProject('Garden', '/fixture/garden', 'main')
    live.workers = structuredClone(p.workers)
    const { page, title, actions } = await open(1366, [p, live])
    await title(trigger).click()
    await page.getByRole('button', { name: /Choose sender Fern/ }).click()
    await page.locator('.project-name').filter({ hasText: 'Orbit' }).click()
    await page.locator('header h1').getByText('Orbit').waitFor()
    await title(trigger).waitFor()
    await page.getByRole('button', { name: /Open Pip/ }).click()
    await page.getByRole('dialog', { name: 'Thread with Pip' }).waitFor()
    assert.deepEqual(actions, [])
  })
})

test('first use separates simulated assignments from Codex sign-in and preserves the draft across setup', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [390, 1440]) {
    const runtime = { online: true, signedIn: true }
    const { page, actions, publish } = await open(width, [demo()], runtime)
    const dialog = page.getByRole('dialog')
    const button = (name, root = page) => root.getByRole('button', { name, exact: true })
    const activate = (el) => (width === 390 ? el.tap() : el.press('Enter'))
    await page.getByText('Demo agents are simulated.').waitFor()
    await activate(page.locator('header .new'))
    await dialog.getByText('Demo · Orbit').waitFor()
    assert.equal(await dialog.getByText(/sign in to Codex/i).count(), 0)
    await page.keyboard.press('Escape')
    runtime.signedIn = false
    await publish()
    await activate(button('Open a repository'))
    await dialog.getByPlaceholder('~/Projects/my-app').fill('/fixture/garden')
    await activate(button('Open repository', dialog))
    await page.getByText('Codex is signed out. Assignments will queue.').waitFor()
    await activate(button('How to connect'))
    await dialog.getByText(/Run codex login/).waitFor()
    await activate(button('Reconnect', dialog))
    await dialog.getByText(/Still signed out/).waitFor()
    await page.keyboard.press('Escape')
    await activate(button('Add agent', page.locator('.empty-office')))
    await dialog.getByLabel('Agent name').fill('Devon')
    await dialog.getByLabel('Role or purpose').fill('Developer')
    await activate(button('Create agent', dialog))
    const composer = dialog.getByLabel('Message Devon')
    await composer.waitFor()
    assert.equal(await composer.evaluate((el) => el === document.activeElement), width !== 390)
    await composer.fill('Inspect the checkout')
    await dialog.getByText('Queue an assignment').waitFor()
    assert.match(await button('Send', dialog).getAttribute('aria-description'), /Sign in to Codex/)
    assert.ok(await button('Send', dialog).isEnabled())
    await activate(button('Connection settings', dialog))
    await dialog.getByText(/Run codex login/).waitFor()
    runtime.online = false
    runtime.error = 'spawn codex ENOENT'
    await publish()
    await dialog.getByText(/couldn’t find the Codex CLI/).waitFor()
    await activate(button('Back', dialog))
    assert.equal(await composer.inputValue(), 'Inspect the checkout')
    await activate(dialog.getByTitle('New task'))
    await dialog.getByText(/Codex CLI not found/).waitFor()
    const title = dialog.locator('[name=title]')
    await title.fill('Add a unit test')
    await activate(button('Connection settings', dialog))
    runtime.online = true
    runtime.signedIn = true
    runtime.error = ''
    await publish()
    await dialog.getByText('Connected and signed in').waitFor()
    await activate(button('Back', dialog))
    assert.equal(await title.inputValue(), 'Add a unit test')
    assert.equal(await button('Connection settings', dialog).count(), 0)
    await activate(button('Back', dialog))
    await dialog.getByText('Ready for an assignment').waitFor()
    assert.equal(await composer.inputValue(), 'Inspect the checkout')
    assert.deepEqual(actions, ['open', 'reconnect', 'worker'])
    await page.close()
  }
})

test('a first keyboard assignment survives dock, search and pane resizing', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [1200, 1440]) {
    const p = makeProject('Garden', '/fixture/garden', 'main')
    const { page, actions, publish } = await open(width, [p])
    const dialog = page.getByRole('dialog')
    const escape = () => page.keyboard.press('Escape')
    const focused = (locator) => locator.evaluate((el) => el === document.activeElement)
    const viewport = (width) => page.setViewportSize({ width, height: 900 })
    const side = page.getByRole('separator', { name: 'Resize sidebar' })
    const chat = page.getByRole('separator', { name: 'Resize chat' })
    const size = async (separator, value) => {
      await separator.waitFor()
      await page.waitForFunction(
        ([el, value]) =>
          el.parentElement?.offsetWidth === value && Number(el.getAttribute('aria-valuenow')) === value,
        [await separator.elementHandle(), value],
      )
    }

    // The default sidebar changes with the viewport.
    const initial = await side.evaluate((el) => el.parentElement.offsetWidth)
    await size(side, initial)
    await side.press('ArrowRight')
    await size(side, initial + 10)

    await page.locator('.empty-office').getByRole('button', { name: 'Add agent' }).press('Enter')
    await dialog.getByLabel('Agent name').fill('Devon')
    await dialog.getByLabel('Role or purpose').fill('Developer')
    await dialog.getByRole('button', { name: 'Create agent' }).press('Enter')
    const composer = dialog.getByLabel('Message Devon')
    await composer.waitFor()
    assert.ok(await focused(composer))
    await page.keyboard.type('Review the API')
    await page.keyboard.press('Control+k')
    await page.getByLabel('Search workspace').waitFor()
    await escape()
    assert.ok(await focused(composer))
    const newTask = dialog.getByTitle('New task')
    await newTask.press('Enter')
    await page.getByRole('dialog', { name: 'New task' }).waitFor()
    await escape()
    assert.ok(await focused(newTask))

    // Overshoot the visible maximum. One keypress must still shrink the pane.
    const box = await chat.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + 80)
    await page.mouse.down()
    await page.mouse.move(box.x - 310, box.y + 80, { steps: 6 })
    await page.mouse.up()
    const max = Math.round(width * 0.42)
    await size(chat, max)
    assert.equal(await chat.getAttribute('aria-valuemax'), String(max))
    await chat.press('ArrowRight')
    await size(chat, max - 10)
    await chat.press('ArrowLeft')
    await size(chat, max)
    await chat.press('Home')
    await size(chat, 360)
    await viewport(1680)
    await chat.press('End')
    await size(chat, 690)

    await composer.focus()
    await viewport(1110)
    await chat.waitFor({ state: 'detached' })
    assert.ok(await focused(composer))
    await viewport(width)
    await size(chat, max)
    assert.ok(await focused(composer))
    assert.equal(await composer.inputValue(), 'Review the API')
    await escape()
    const desk = page.getByRole('button', { name: 'Open Devon · Developer' })
    assert.ok(await focused(desk))

    // Reloading while the pane was constrained must not shrink the saved preference.
    await page.reload()
    await publish()
    await desk.press('Enter')
    await size(chat, max)
    assert.equal(await focused(composer), false)
    await viewport(1680)
    await size(chat, 690)
    await size(side, initial + 10)
    await escape()
    assert.ok(await focused(desk))
    assert.deepEqual(actions, ['worker'])
    await page.close()
  }
})
