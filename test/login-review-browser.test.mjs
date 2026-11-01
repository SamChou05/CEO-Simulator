import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('a restart hold requires explicit review of the exact Codex profile in Connection', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true })
  page.setDefaultTimeout(4500)
  const p = makeProject('Garden', '/fixture', 'main')
  const primary = { id: 'default', name: 'Default', provider: 'codex', online: true, signedIn: true }
  const work = {
    ...primary,
    id: 'work',
    name: 'Studio',
    accountChanged: true,
    loginReview: 'opaque-review-1',
  }
  const other = {
    ...primary,
    id: 'other',
    name: 'Other',
    online: false,
    accountChanged: true,
    loginReview: 'opaque-review-2',
  }
  p.workers = [primary, work].map(({ id }, skin) => ({
    id,
    accountId: id,
    skin,
    name: skin ? 'Bea' : 'Ada',
    role: 'Dev',
    chat: [],
  }))
  p.tasks = [{ id: 'task', worker: 'work', title: 'Prepare docs', at: 1, status: 'queued', deps: [] }]
  const state = { projects: [p], online: true, signedIn: true, accounts: [primary, work, other] }
  const actions = [],
    errors = []
  const pending = Promise.withResolvers()
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      const action = route.request().postDataJSON()
      actions.push(action)
      if (action.type === 'confirmLogin' && action.accountId === 'work') await pending.promise
      return route.fulfill({ json: {} })
    }
    if (route.request().method() !== 'GET') errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      set onerror(fn) {
        window.disconnect = fn
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('aside .connection').press('Enter')
  const panel = page.getByRole('dialog')
  const recovery = panel.getByRole('region', { name: 'Affected agents' })
  const button = (name) => panel.getByRole('button', { name, exact: true })
  const review = (name) => button('Review sign-in for ' + name)
  const publish = () => page.evaluate((data) => window.publish(data), state)
  await review('Studio').waitFor()
  await page.setViewportSize({ width: 320, height: 660 })
  assert.equal(await review('Default').count(), 0)
  assert.equal(await review('Other').count(), 1)
  assert.match(await recovery.innerText(), /Studio · Sign-in changed.*Bea.*1 queued/s)
  assert.doesNotMatch(await recovery.innerText(), /Ada|opaque-review/)
  await review('Studio').press('Enter')
  const check = recovery.getByRole('checkbox')
  const submit = button('Confirm sign-in')
  assert.match(await recovery.innerText(), /native Codex.*Queued work.*all projects/s)
  assert.ok(await submit.isDisabled())
  assert.ok(await check.evaluate((el) => el === document.activeElement))
  await check.press('Space')
  assert.ok(await submit.isEnabled())
  assert.ok(await panel.locator('.pref-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Cancel').press('Enter')
  assert.ok(await review('Studio').evaluate((el) => el === document.activeElement))
  assert.equal(await submit.count(), 0)
  await review('Studio').press('Enter')
  assert.ok(!(await check.isChecked()))
  await check.press('Space')
  work.loginReview = 'opaque-review-3'
  await publish()
  await submit.waitFor({ state: 'detached' })
  await review('Studio').press('Enter')
  await check.press('Space')
  await page.evaluate(() => window.disconnect())
  await review('Studio').waitFor({ state: 'detached' })
  await publish()
  await review('Studio').press('Enter')
  assert.ok(!(await check.isChecked()))
  await check.press('Space')
  p.tasks.push({ ...p.tasks[0], id: 'next' })
  await publish()
  await recovery.getByText(/2 queued/).waitFor()
  assert.equal(await submit.count(), 0)
  assert.deepEqual(actions, [])
  await Promise.all([page.waitForResponse('**/api/state'), button('Refresh all').press('Enter')])
  await review('Studio').press('Enter')
  await check.press('Space')
  await page.keyboard.press('Tab')
  assert.ok(await submit.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await submit.waitFor({ state: 'detached' })
  delete work.accountChanged
  delete work.loginReview
  pending.resolve()
  await panel.getByText('2 of 3 online').waitFor()
  assert.equal(await review('Studio').count(), 0)
  assert.equal(await review('Other').count(), 1)

  // Ambiguous or non-Codex records and ordinary same-session holds have no override.
  for (const extra of [
    { ...other, name: 'Copy', loginReview: 'different' },
    { ...work, name: 'other' },
    { ...work, loginReview: other.loginReview },
  ]) {
    state.accounts = [primary, other, extra]
    await publish()
    await review('Other').waitFor({ state: 'detached' })
  }
  state.accounts = [primary, { ...other, provider: 'claude' }]
  await publish()
  await panel.getByText('claude', { exact: true }).waitFor()
  assert.equal(await review('Other').count(), 0)
  delete state.accounts
  state.accountChanged = true
  state.online = false
  await publish()
  await button('Reconnect').waitFor()
  assert.equal(await review('Default').count(), 0)
  state.loginReview = 'opaque-single'
  state.defaultHomeChanged = true
  await publish()
  await panel.getByText(/Restore the original CODEX_HOME/).waitFor()
  await panel.getByText(/Confirming will use the new folder/).waitFor()
  await review('Default').press('Enter')
  await check.press('Space')
  // Do not carry consent between a folder change and an ordinary sign-in hold.
  delete state.defaultHomeChanged
  await publish()
  await submit.waitFor({ state: 'detached' })
  await review('Default').press('Enter')
  assert.ok(!(await check.isChecked()))
  await check.press('Space')
  await Promise.all([page.waitForResponse('**/api/state'), button('Reconnect').press('Enter')])
  await submit.waitFor({ state: 'detached' })
  await review('Default').press('Enter')
  assert.ok(!(await check.isChecked()))
  await check.press('Space')
  await Promise.all([page.waitForResponse('**/api/state'), submit.press('Enter')])
  await submit.waitFor({ state: 'detached' })

  // Local persistence failure remains visible even when the CLI looks healthy.
  delete state.accountChanged
  delete state.loginReview
  state.online = true
  const alert = panel.getByRole('alert').filter({ hasText: /save the sign-in hold status/ })
  for (const accounts of [[primary, work], undefined]) {
    state.accounts = accounts
    state.loginReviewError = 'Failed write to /private/fixture.db'
    await publish()
    await alert.waitFor()
    assert.doesNotMatch(await panel.innerText(), /fixture.db/)
    delete state.loginReviewError
    await publish()
    await alert.waitFor({ state: 'detached' })
  }
  assert.deepEqual(
    actions.map(({ key, project, ...action }) => action),
    [
      { type: 'reconnect' },
      { type: 'confirmLogin', accountId: 'work', expectedLoginReview: 'opaque-review-3' },
      { type: 'reconnect' },
      { type: 'confirmLogin', accountId: 'default', expectedLoginReview: 'opaque-single' },
    ],
  )
  assert.ok(actions.every((a) => typeof a.key === 'string' && a.key.length))
  assert.equal(new Set(actions.map((a) => a.key)).size, 4)
  assert.deepEqual(errors, [])
})
