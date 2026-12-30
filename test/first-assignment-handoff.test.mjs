import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { relayServer } from './helpers/relay-server.mjs'
import { start } from './helpers/team-project.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' })
const first = (page) => page.getByRole('textbox', { name: 'First assignment', exact: true })
const mode = (page) => page.getByRole('combobox', { name: 'Assignment mode' })
const saved = (page) =>
  page.waitForFunction(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true })))
const handoff = (page) => button(page, /Use in new task|Review task draft/)
const failNextSave = (page) =>
  page.evaluate(() => {
    const add = IDBObjectStore.prototype.add
    IDBObjectStore.prototype.add = function (...args) {
      if (this.transaction.db.name === 'relay-first-assignments') {
        IDBObjectStore.prototype.add = add
        throw new DOMException('Full', 'QuotaExceededError')
      }
      return add.apply(this, args)
    }
  })

const goal = 'Change checkout totals.\nKeep the API unchanged.'
const expected = 'Expect 1\n2 returns\n3 coupon checks'
const edits = {
  title: '  Review the totals 🌱  ',
  context: '  Verify discounts.\n\nCheck cents.  ',
  expected: '  Keep 1\n2 café cases  ',
  files: 'src/totals.ts',
}

test(
  'a reviewed first task survives restart, exact retry and a lost acknowledgement without a second assignment',
  { timeout: 60000 },
  async (t) => {
    const built = process.env.RELAY_TEST_BUILT === '1'
    const bundle = !built && (await workspaceBundle({ production: true, fonts: true }))
    const app = relayServer('task-handoff', { built })
    let browser, page
    const requests = [],
      errors = []
    t.after(async () => {
      await app.cleanup(browser)
      assert.deepEqual(errors, [])
    })
    const repo = join(app.home, 'Orchard')
    execFileSync('git', ['init', '-q', '-b', 'main', repo], { env: app.env })
    async function launch() {
      const url = await app.start()
      browser = await chromium.launchPersistentContext(join(app.home, 'browser'), {
        viewport: { width: 1024, height: 640 },
      })
      browser.setDefaultTimeout(8000)
      browser.on('weberror', (error) => errors.push(error.error().message))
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
      browser.on('request', (request) => {
        if (request.url() !== url + '/api/action') return
        const action = request.postDataJSON()
        if (['task', 'startFirstTask', 'launchMission'].includes(action.type)) requests.push(action)
      })
      page = browser.pages()[0]
      await page.goto(url)
    }
    async function restart() {
      await saved(page)
      await browser.close()
      await app.stop()
      await launch()
    }
    const dialog = () => page.getByRole('dialog')
    const field = (name) => dialog().locator('[name="' + name + '"]')
    try {
      await launch()
    } catch (error) {
      if (error.message.includes("Executable doesn't exist")) return t.skip('Install Playwright Chromium')
      throw error
    }
    await button(page.locator('.side-bottom'), 'Open repository').click()
    await dialog().getByLabel('Repository path').fill(repo)
    await button(dialog(), 'Open repository').click()
    await first(page).fill(goal)
    await mode(page).selectOption('lead')
    await button(page, 'Add expected result').click()
    await page.getByRole('textbox', { name: 'Expected result' }).fill(expected)
    await button(page.locator('.first-toolbar'), 'More actions').click()
    await button(page, 'Preview Build and review trio').click()
    await button(dialog(), 'Create 3 agents').click()
    await button(dialog(), 'Review rule').waitFor()
    await button(dialog(), 'Close').click()

    // Miss the change notification intentionally. The storage transaction must
    // still reject the old source, even if the button appeared to be ready.
    const sleeping = await browser.newPage()
    await sleeping.addInitScript(() => {
      window.BroadcastChannel = undefined
      window.addEventListener('focus', (e) => e.stopImmediatePropagation())
    })
    await sleeping.goto(page.url())
    await handoff(sleeping).click()
    await first(page).fill(goal + ' Verify discounts.')
    await saved(page)
    await button(sleeping, 'Request plan').click()
    await sleeping
      .getByRole('dialog')
      .getByText(/draft changed in another window/)
      .waitFor()
    await sleeping.close()
    assert.deepEqual(requests, [])

    await handoff(page).click()
    assert.equal(await field('expected').inputValue(), expected)
    const plan = dialog().getByLabel('Draft a mission for my review')
    assert.ok(await plan.isChecked())
    assert.ok(await plan.isDisabled())
    for (const [name, value] of Object.entries(edits)) await field(name).fill(value)
    await restart()
    assert.equal(await first(page).inputValue(), goal + ' Verify discounts.')
    await handoff(page).click()
    for (const [name, value] of Object.entries(edits)) assert.equal(await field(name).inputValue(), value)
    assert.ok(await field('review').isChecked())
    assert.ok(await field('review').isDisabled())
    assert.deepEqual(requests, [])

    // An interrupted request before acceptance must retain a single exact key.
    await page.route('**/api/action', (route) => route.abort('connectionreset'), { times: 1 })
    await button(dialog(), 'Request plan').click()
    await dialog()
      .getByText(/Delivery unconfirmed/)
      .waitFor()
    await restart()
    await handoff(page).click()
    assert.equal(requests.length, 1)
    const accepted = Promise.withResolvers()
    await page.route(
      '**/api/action',
      async (route) => {
        const response = await route.fetch()
        accepted.resolve(await response.json())
        await route.abort('connectionreset')
      },
      { times: 1 },
    )
    await button(dialog(), 'Retry assignment').click()
    const receipt = await accepted.promise
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[0], requests[1])
    assert.equal(receipt.result, requests[0].key)
    await restart()
    await page.getByRole('heading', { name: 'Orchard', exact: true }).waitFor()
    const project = (await app.state()).projects.find((p) => p.cwd === repo)
    assert.equal(project.tasks.length, 1)
    const [task] = project.tasks
    assert.equal(task.id, receipt.result)
    assert.equal(task.worker, project.workers.find((w) => w.name === 'Luna').id)
    assert.equal(task.planOnly, true)
    assert.equal(task.review, true)
    for (const [name, value] of Object.entries(edits)) assert.equal(task[name], value.trim())
    assert.equal(await handoff(page).count(), 0)
    assert.equal(requests.length, 2)
  },
)

test('first task keeps review settings, blocks a changed login and recovers a failed write', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, assignment, button, relay, dialog, actions } = app
  const publish = (snapshot = relay.snapshot()) => page.evaluate((s) => window.publish(s), snapshot)
  await assignment.fill(goal)
  await page.getByRole('checkbox', { name: 'Review result' }).check()
  await mode(page).selectOption('lead')
  p.model = 'updated'
  await publish()
  await button('Use current settings').click()
  await mode(page).selectOption('solo')
  assert.ok(await page.getByRole('checkbox', { name: 'Review result' }).isChecked())
  p.workers = [{ id: 'lead', name: 'Luna', role: 'Lead', skin: 0, lead: true, chat: [] }]
  const held = { ...relay.snapshot(), accountChanged: true }
  await publish(held)
  await page.locator('.first-recovery').waitFor()
  assert.equal(await handoff(page).count(), 0)
  await publish()
  await handoff(page).click()
  const submit = button('Assign task', dialog)
  await submit.waitFor()
  assert.ok(await submit.isEnabled())
  await publish(held)
  await dialog.getByText(/Check the original checkout/).waitFor()
  assert.ok(await submit.isDisabled())
  await publish()
  await failNextSave(page)
  await dialog.locator('[name=context]').fill('Keep this newer context.')
  await button('Retry save', dialog).waitFor()
  assert.ok(await submit.isDisabled())
  assert.equal(
    await page.evaluate(() => window.dispatchEvent(new Event('relay:can-quit', { cancelable: true }))),
    false,
  )
  await button('Retry save', dialog).click()
  await saved(page)
  await app.reload()
  await handoff(page).click()
  assert.equal(await dialog.locator('[name=context]').inputValue(), 'Keep this newer context.')
  assert.deepEqual(actions, [])
})

test('a paired assignment cannot be downgraded to one worker', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, assignment, relay, actions } = app
  await assignment.fill(goal)
  await mode(page).selectOption('pair')
  p.workers = [{ id: 'developer', name: 'Pat', role: 'Developer', skin: 1, lead: false, chat: [] }]
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  await page.getByText(/Build and review needs a connected builder/).waitFor()
  assert.ok(await handoff(page).isDisabled())
  assert.deepEqual(actions, [])
})

test('a failed preflight does not send or create a retry, and discarding edits keeps only the original prompt', async (t) => {
  const app = await start(t)
  if (!app) return
  const { p, relay, page, assignment, button, dialog, actions } = app
  await assignment.fill(goal)
  await saved(page)
  p.workers = [{ id: 'developer', name: 'Pat', role: 'Developer', skin: 1, lead: false, chat: [] }]
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  await handoff(page).click()
  await dialog.locator('[name=title]').fill('Edited task only')
  await saved(page)
  await failNextSave(page)
  await button('Assign task', dialog).click()
  await button('Retry save', dialog).waitFor()
  assert.equal(await dialog.getByText(/Delivery unconfirmed/).count(), 0)
  assert.equal(await dialog.locator('[name=title]').inputValue(), 'Edited task only')
  await button('Retry save', dialog).click()
  await saved(page)
  await button('Close', dialog).click()
  await button('Discard task edits').click()
  await saved(page)
  await app.reload()
  assert.equal(await assignment.inputValue(), goal)
  await handoff(page).waitFor()
  assert.equal(await page.getByLabel('Open another first assignment').count(), 0)
  await handoff(page).click()
  assert.equal(await dialog.locator('[name=title]').inputValue(), goal)
  assert.deepEqual(actions, [])
})
