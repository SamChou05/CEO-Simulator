import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'

function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.paused = true
  p.workers = ['Ari', 'Bea'].map((id, skin) => ({ id, name: id, skin, role: 'Developer', chat: [] }))
  // Matching local IDs in both projects make unintended draft reuse visible.
  p.tasks.push({
    id: 'schema',
    worker: 'Ari',
    title: name + ' schema',
    status: 'completed',
    result: name + ' ready',
    files: name + '.ts',
    at: Date.now(),
    deps: [],
  })
  return p
}

// Run the app's real panel stack and request serialization, with no live
// provider. Intercept the response only after the coordinator saves the POST.
async function fixture(t, browser, output, viewport) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(project('Catalog'))
  db.save(project('Search'))
  const relay = new Coordinator(db, new EventEmitter())
  const [catalog, search] = relay.projects
  const page = await browser.newPage({ offline: true, viewport, hasTouch: viewport.width < 700 })
  page.setDefaultTimeout(5000)
  const actions = []
  const errors = []
  const network = {}
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/*', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    const action = path === '/api/action' && request.postDataJSON()
    if (!['message', 'sendUpdate', 'dismissDeferred'].includes(action.type)) {
      errors.push(action || path)
      return route.abort()
    }
    actions.push(action)
    let result
    try {
      result = await relay.action(action)
    } catch (error) {
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
    if (network.lose) {
      network.lose = false
      return route.abort()
    }
    if (network.delay) await network.delay
    return route.fulfill({ json: { result } })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((snapshot) => {
    window.EventSource = class {
      set onmessage(handler) {
        handler({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  }, relay.snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  const dialog = page.getByRole('dialog')
  const button = (name) => dialog.getByRole('button', { name, exact: true })
  const field = (name) => dialog.getByRole('textbox', { name, exact: true })
  const defer = dialog.getByRole('checkbox', { name: /Deliver with next assignment/ })
  const handoff = async (name) => {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(name + ' schema')
    await page.getByRole('option', { name: new RegExp(name + ' schema') }).click()
    await button('Hand off result').click()
    await field('Result').waitFor()
  }
  return { page, dialog, button, field, defer, handoff, catalog, search, actions, network }
}

test('message drafts, receipts and retries stay with the intended assignment', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the message composer tests')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    loader: { '.woff2': 'empty' },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const output = (ext) => outputFiles.find((file) => file.path.endsWith(ext)).text

  await t.test('editing a rejected message starts a new request and preserves delivery timing', async (t) => {
    const { page, dialog, field, button, defer, catalog, actions } = await fixture(t, browser, output, {
      width: 1366,
      height: 768,
    })
    await page.locator('nav').getByRole('button', { name: 'Messages', exact: true }).click()
    await page.getByTitle('New message', { exact: true }).click()
    await dialog.getByRole('button', { name: /Catalog/ }).click()
    await field('Message').fill('   ')
    await defer.check()
    await button('Send message').click()
    await page.getByText('Text is required', { exact: true }).waitFor()
    assert.equal(catalog.messages.length, 0)
    await field('Message').fill('New schema ready')
    await button('Question').click()
    await button('Message').click()
    assert.ok(await defer.isChecked())
    await button('Send message').click()
    await button('Dismiss delivery').waitFor()
    assert.equal(actions.length, 2)
    assert.notEqual(actions[0].key, actions[1].key)
    assert.equal(catalog.messages.length, 1)
    assert.equal(catalog.messages[0].defer, true)
    assert.equal(await button('Back').count(), 0)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached' })
  })

  await t.test('a lost response retries one delivery and Back skips the submitted form', async (t) => {
    const { page, button, field, defer, handoff, catalog, actions, network } = await fixture(
      t,
      browser,
      output,
      {
        width: 1366,
        height: 768,
      },
    )
    await handoff('Catalog')
    await field('Remaining work').fill('Generate client bindings')
    await defer.check()
    await button('Question').click()
    assert.equal(await defer.count(), 0)
    await button('Message').click()
    assert.ok(await defer.isChecked())
    await button('Handoff').click()
    assert.equal(await field('Remaining work').inputValue(), 'Generate client bindings')
    network.lose = true
    await button('Send handoff').click()
    await page.getByText('Failed to fetch', { exact: true }).waitFor()
    assert.equal(await field('Remaining work').inputValue(), 'Generate client bindings')
    assert.ok(await defer.isChecked())
    await button('Send handoff').click()
    await button('Dismiss delivery').waitFor()
    assert.equal(actions.length, 2)
    assert.deepEqual(actions[0], actions[1])
    assert.equal(catalog.messages.length, 1)
    const [m] = catalog.messages
    assert.equal(m.task, 'schema')
    assert.equal(m.defer, true)
    assert.equal(m.remaining, 'Generate client bindings')
    await button('Back').click()
    await button('Handoff to Bea · Next assignment').click()

    // A reply is a fresh draft, and a question must not inherit deferred
    // timing or send the remaining work from a different tab.
    await button('Reply').click()
    assert.equal(await defer.isChecked(), false)
    await defer.check()
    await button('Handoff').click()
    await field('Remaining work').fill('Private draft')
    await button('Question').click()
    await field('Question').fill('Which version?')
    await button('Send question').click()
    await page.getByText('Which version?', { exact: true }).waitFor()
    assert.equal(actions.length, 3)
    assert.equal(actions[2].defer, undefined)
    assert.equal(actions[2].remaining, undefined)
    assert.equal(actions[2].to, 'Ari')
    assert.equal(actions[2].from, 'Bea')
    await page.keyboard.press('Escape')
    await button('Dismiss delivery').waitFor()
    await page.keyboard.press('Escape')
    await button('Hand off result').waitFor()
    assert.equal(actions.length, 3)
  })

  await t.test(
    'team update retry returns the exact original receipts; dismissal applies only to one agent',
    async (t) => {
      const { page, dialog, button, field, catalog, search, actions, network } = await fixture(
        t,
        browser,
        output,
        { width: 1230, height: 780 },
      )
      await page.locator('nav').getByRole('button', { name: 'Messages', exact: true }).click()
      await page.getByTitle('New message', { exact: true }).click()
      await dialog.getByRole('button', { name: /Catalog/ }).click()
      await field('Message').fill('Only for Ari')
      await button('Share team update').click()
      await dialog.getByRole('checkbox', { name: /Bea/ }).check()
      await dialog.getByRole('checkbox', { name: /Ari/ }).check()
      await field('Update').fill('Shared artifact ready')
      await button('Review update').click()
      assert.equal(actions.length, 0)
      network.lose = true
      await button('Queue update').click()
      await page.getByText('Failed to fetch', { exact: true }).waitFor()
      assert.equal(catalog.messages.length, 2)
      assert.equal(await field('Update').inputValue(), 'Shared artifact ready')
      await button('Review update').click()
      await button('Queue update').click()
      await button('Dismiss delivery').waitFor()
      assert.deepEqual(actions[0], actions[1])
      assert.equal(catalog.messages.length, 2)
      assert.equal(catalog.messages[0].to, 'Bea')
      assert.ok(catalog.messages.every((m) => m.defer && m.state === 'sent' && !m.attempt && m.createdByUser))
      assert.ok(catalog.messages[0].updateId)
      assert.equal(catalog.messages[0].updateId, catalog.messages[1].updateId)
      assert.equal(await button('Back').count(), 0)
      const receipts = dialog.getByRole('region', { name: 'Team update receipts' })
      await receipts.getByRole('button', { name: /Ari/ }).click()
      await button('Dismiss delivery').click()
      await button('Confirm dismissal').click()
      await page.getByText('This delivery was dismissed.').waitFor()
      assert.ok(catalog.messages[1].dismissed)
      assert.ok(!catalog.messages[0].dismissed)
      assert.equal(search.messages.length, 0)
      assert.equal(actions.length, 3)
    },
  )

  await t.test(
    'a late response cannot reopen a dismissed composer over another project on a phone',
    async (t) => {
      const { page, button, field, defer, handoff, catalog, search, actions, network } = await fixture(
        t,
        browser,
        output,
        {
          width: 390,
          height: 844,
        },
      )
      await handoff('Catalog')
      await defer.check()
      await field('Remaining work').fill('Private catalog draft')
      await handoff('Search')
      assert.equal(await field('Result').inputValue(), 'Search ready')
      assert.equal(await field('Relevant files').inputValue(), 'Search.ts')
      assert.equal(await field('Remaining work').inputValue(), '')
      assert.equal(await defer.isChecked(), false)
      await field('Remaining work').fill('Index titles')
      await defer.check()
      const pending = Promise.withResolvers()
      network.delay = pending.promise
      const posted = page.waitForRequest('**/api/action')
      await button('Send handoff').click()
      await posted
      assert.ok(await button('Send handoff').isDisabled())
      await button('Back').click()
      await button('Hand off result').waitFor()
      await handoff('Catalog')
      await field('Remaining work').fill('New draft')
      const refreshed = page.waitForResponse('**/api/state')
      pending.resolve()
      await (await refreshed).finished()
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      )
      assert.equal(await field('Remaining work').inputValue(), 'New draft')
      assert.equal(await defer.isChecked(), false)
      assert.equal(actions.length, 1)
      assert.equal(actions[0].project, search.id)
      assert.equal(search.messages.length, 1)
      assert.equal(catalog.messages.length, 0)
    },
  )
})
