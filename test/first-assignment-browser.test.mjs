import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'
import { start } from './helpers/team-project.mjs'
import { relayServer } from './helpers/relay-server.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Serve current UI sources without requiring a previous dist build. All
// snapshots, events, actions and their receipts come from the real host.
async function openWorkspace(page, url, bundle) {
  await page.route('**/*', (route) => {
    const target = new URL(route.request().url())
    if (target.origin !== url) return route.abort()
    if (target.pathname === '/')
      return route.fulfill({
        contentType: 'text/html',
        body:
          '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
          '<link rel="stylesheet" href="/app.css"><body style="margin:0"><div id="root"></div><script src="/app.js"></script>',
      })
    if (target.pathname === '/app.css')
      return route.fulfill({ contentType: 'text/css', body: bundle('.css') })
    if (target.pathname === '/app.js')
      return route.fulfill({ contentType: 'text/javascript', body: bundle('.js') })
    return route.continue()
  })
  await page.goto(url)
}

test(
  'one prompt opens a persistent offline assignment in a fresh checkout',
  { timeout: 60000 },
  async (t) => {
    let browser
    try {
      browser = await chromium.launch()
    } catch (error) {
      if (!error.message.includes("Executable doesn't exist")) throw error
      return t.skip('Install Playwright Chromium to test the first assignment')
    }
    t.after(() => browser.close())
    const bundle = await workspaceBundle({ production: true, fonts: true })
    for (const width of [1366, 840, 390]) {
      await t.test('first visit at ' + width + 'px', async (t) => {
        const mobile = width === 390
        const compact = width === 840
        const app = relayServer('first-assignment')
        const page = await browser.newPage({
          viewport: { width, height: compact ? 560 : 844 },
          hasTouch: mobile,
          reducedMotion: 'reduce',
        })
        t.after(() => app.cleanup(page))
        const repo = join(app.home, 'Fresh')
        execFileSync('git', ['init', '--quiet', '-b', 'main', repo], { env: app.env })
        const url = await app.start()
        const errors = []
        const submits = []
        page.setDefaultTimeout(10000)
        page.on('pageerror', (error) => errors.push(error.message))
        page.on('request', (request) => {
          if (request.url() === url + '/api/action' && request.postDataJSON().type === 'startFirstTask')
            submits.push(request)
        })
        const button = (name, area = page) => area.getByRole('button', { name, exact: true })
        const activate = (item) => (mobile ? item.tap() : item.click())
        const dialog = page.getByRole('dialog')
        const assignment = page.getByRole('textbox', { name: 'First assignment', exact: true })
        const queue = button('Queue task')
        const goal = 'Review the checkout and propose a test plan.'
        await openWorkspace(page, url, bundle)
        if (mobile || compact) await activate(button('Show sidebar'))
        await activate(button('Open repository', page.locator('.side-bottom')))
        await dialog.getByLabel('Repository path').fill(repo)
        await activate(button('Open repository', dialog))
        await assignment.waitFor()
        await page.evaluate(() => document.fonts.ready)
        if (!mobile) assert.ok(await assignment.evaluate((el) => el === document.activeElement))
        assert.ok(await queue.isDisabled())
        await assignment.pressSequentially(goal)
        const outcome = 'Identify risky areas and recommend integration tests.'
        if (!mobile) {
          const field = page.getByRole('textbox', { name: 'Expected result', exact: true })
          if (compact) {
            // Review reveals a field earlier in the tab order than its checkbox.
            const review = page.getByRole('checkbox', { name: 'Review result' })
            await page.keyboard.press('Tab')
            await page.keyboard.press('Tab')
            await page.keyboard.press('Tab')
            assert.ok(await review.evaluate((el) => el === document.activeElement))
            await page.keyboard.press('Space')
            await field.waitFor()
            assert.ok(
              await field.evaluate((el) => el === document.activeElement),
              'Focus the newly revealed criteria',
            )
            await page.keyboard.type(outcome)
            assert.ok(await review.isChecked())
            assert.equal(await field.inputValue(), outcome)
          } else {
            await button('Add expected result').click()
            assert.ok(await field.evaluate((el) => el === document.activeElement))
            await field.fill(outcome)
          }
        }
        // Submit from List by touch and from Office with the keyboard.
        for (const view of mobile ? ['Office', 'List'] : ['List', 'Office']) {
          await activate(button(view))
          await assignment.waitFor()
          assert.equal(await button(view).getAttribute('aria-pressed'), 'true')
          assert.equal(await assignment.inputValue(), goal)
          assert.ok(await queue.isEnabled())
          for (const control of [assignment, queue]) {
            const box = await control.boundingBox()
            assert.ok(box && box.x >= 0 && box.x + box.width <= width + 1, view + ' fits the viewport')
          }
        }
        assert.equal(submits.length, 0)
        if (mobile) await queue.tap()
        else await assignment.press('ControlOrMeta+Enter')
        await dialog.getByRole('textbox', { name: 'Message Codex', exact: true }).waitFor()
        await dialog.getByText(goal, { exact: true }).first().waitFor()
        assert.equal(submits.length, 1)
        const response = await submits[0].response()
        assert.ok(response.ok())
        const { result } = await response.json()
        assert.equal(result.task, submits[0].postDataJSON().key)

        async function verify() {
          const snapshot = await app.state()
          assert.equal(snapshot.online, false)
          const project = snapshot.projects.find((p) => p.cwd === repo)
          assert.ok(project)
          assert.equal(project.workers.length, 1)
          assert.equal(project.tasks.length, 1)
          const [worker] = project.workers
          const [task] = project.tasks
          assert.equal(worker.name, 'Codex')
          assert.equal(worker.id, result.worker)
          assert.equal(task.id, result.task)
          assert.equal(task.worker, worker.id)
          assert.equal(task.title, goal)
          assert.equal(task.review, compact)
          if (!mobile) assert.equal(task.expected, outcome)
          assert.equal(task.status, 'queued')
          assert.ok(!worker.run)
        }
        await verify()
        if (mobile) await page.reload()
        else await app.restart(page)
        await page.getByRole('heading', { name: 'Fresh', exact: true }).waitFor()
        assert.equal(await assignment.count(), 0)
        await verify()
        assert.equal(submits.length, 1)
        assert.deepEqual(errors, [])
      })
    }
  },
)

test('a long first assignment keeps the Build and review limit in sight in both compact views', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, form, assignment, expected, button, actions, errors } = app
  await page.setViewportSize({ width: 840, height: 560 })
  const goal =
    'Review the returns screen.\n' +
    'Check the mobile layout with an unavailable original order and an archived receipt.\n'.repeat(57)
  const checks = 'The note should be visible and the later order should remain unchanged.\n'.repeat(22)
  const mode = form.getByRole('combobox', { name: 'Assignment mode' })
  await assignment.fill(goal)
  await button('Add expected result', form).press('Enter')
  await expected.fill(checks)
  await page.evaluate(() => document.fonts.ready)
  for (const view of ['Office', 'List']) {
    if (view === 'List') await button(view).press('Enter')
    await expected.focus()
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    assert.ok(await mode.evaluate((el) => document.activeElement === el))
    await page.keyboard.press('b')
    const warning = form.getByRole('alert').filter({ hasText: '4,000 characters' })
    await warning.waitFor()
    assert.ok(await button('Queue pair', form).isDisabled())
    for (const item of [mode, warning]) {
      assert.ok(
        await item.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return el.contains(
            document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2),
          )
        }),
        view + ' should show the selected mode and the reason submission is blocked',
      )
    }
    assert.ok(await mode.evaluate((el) => document.activeElement === el))
    await mode.selectOption('solo')
    assert.ok(await button('Queue task', form).isEnabled())
    assert.equal(await assignment.inputValue(), goal)
    assert.equal(await expected.inputValue(), checks)
  }
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('compact submission failures stay visible beside Retry and preserve both draft fields', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, form, assignment, expected, button, errors } = app
  await page.setViewportSize({ width: 840, height: 560 })
  const message = 'Could not create the assignment. Check the checkout and try again.'
  const attempts = []
  await page.route('**/api/action', (route) => {
    const body = route.request().postDataJSON()
    if (body.type !== 'startFirstTask') return route.fallback()
    attempts.push(body)
    if (attempts.length === 1) return route.fulfill({ status: 400, json: { error: message } })
    return route.abort()
  })
  const prompt = 'Check archived receipts on the returns screen.\n'.repeat(80)
  const criteria = 'The archived order should stay unchanged.\n'.repeat(30)
  await assignment.fill(prompt)
  await button('Add expected result', form).click()
  await expected.fill(criteria)
  await assignment.focus()
  await assignment.evaluate((el) => el.setSelectionRange(32, 58, 'backward'))
  for (const [text, action] of [
    [message, 'Queue task'],
    [/Delivery unconfirmed/, 'Retry'],
  ]) {
    await page.keyboard.press('Control+Enter')
    const notice = form.getByRole('status').filter({ hasText: text })
    await notice.waitFor()
    assert.equal(await page.locator('.toast').count(), 0)
    for (const control of [notice, button(action, form)]) {
      assert.ok(
        await control.evaluate((el) => {
          const r = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        }),
      )
    }
    assert.deepEqual(
      await assignment.evaluate((el) => [el === document.activeElement, el.selectionStart, el.selectionEnd]),
      [true, 32, 58],
    )
    assert.equal(await assignment.inputValue(), prompt)
    assert.equal(await expected.inputValue(), criteria)
  }
  assert.equal(attempts.length, 2)
  await button('Retry', form).click()
  await form
    .getByRole('status')
    .filter({ hasText: /Delivery unconfirmed/ })
    .waitFor()
  assert.equal(attempts.length, 3)
  assert.deepEqual(attempts[2], attempts[1])
  assert.equal(await expected.inputValue(), criteria)
  assert.deepEqual(errors, [])
})
