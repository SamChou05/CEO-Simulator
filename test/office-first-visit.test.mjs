import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { demo } from '../server/demo.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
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
  const output = await workspaceBundle({ fonts: true })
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
        if (a.type === 'history') return route.fulfill({ json: { result: [] } })
        actions.push(a.type)
        if (a.type === 'reconnect') return route.fulfill({ json: { result: null } })
        if (a.type === 'open') {
          const p = makeProject('Garden', a.cwd, 'main')
          projects.push(p)
          return route.fulfill({ json: { result: p.id } })
        }
        if (a.type === 'startFirstTask') {
          const p = projects.find((p) => p.id === a.project)
          const worker = 'first-' + a.key
          p.workers.push({ id: worker, name: 'Codex', role: 'Developer', skin: 1, chat: [] })
          p.tasks.push({ id: a.key, worker, title: a.text, status: 'queued', at: 1, deps: [] })
          return route.fulfill({ json: { result: { worker, task: a.key } } })
        }
        if (a.type === 'task') {
          const p = projects.find((p) => p.id === a.project)
          p.tasks.push({ id: a.key, worker: a.worker, title: a.title, status: 'queued', at: 1, deps: [] })
          return route.fulfill({ json: { result: a.key } })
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

test('the active thread and workspace target one project', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [390, 1366]) {
    await t.test('creating an agent from Orbit targets its repository at ' + width + 'px', async (t) => {
      const repo = makeProject('Orchard', '/fixture/orchard', 'main')
      const orbit = demo()
      const { page, actions, sidebar, publish } = await open(width, [orbit, repo])
      t.after(() => page.close())
      const activate = (el) => (width === 390 ? el.tap() : el.press('Enter'))
      const dialog = page.getByRole('dialog')
      const heading = page.locator('header h1')
      const selectOrbit = async () => {
        await sidebar()
        await activate(page.locator('.project-name').filter({ hasText: 'Orbit' }))
        await heading.getByText('Orbit').waitFor()
      }
      const add = async () => {
        await sidebar()
        await activate(page.locator('.side-project').filter({ hasText: 'Orchard' }).locator('.add-agent'))
        await dialog.getByText('Orchard', { exact: true }).waitFor()
      }
      await selectOrbit()
      await add()
      await activate(dialog.getByRole('button', { name: 'Cancel' }))
      await heading.getByText('Orbit').waitFor()
      await add()
      await dialog.getByLabel('Agent name').fill('Iris')
      await dialog.getByLabel('Role or purpose').fill('Developer')
      await activate(dialog.getByRole('button', { name: 'Create agent' }))
      const composer = dialog.getByLabel('Message Iris')
      await composer.waitFor()
      assert.equal(await heading.innerText(), repo.name)
      assert.equal(await page.locator('.demo-note').count(), 0)
      assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), repo.id)
      await dialog.getByText('Orchard · Developer').waitFor()
      const requested = page.waitForRequest(
        (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'task',
      )
      const release = Promise.withResolvers()
      await page.route('**/api/action', async (route) => {
        if (route.request().postDataJSON().type === 'task') {
          await release.promise
        }
        await route.fallback()
      })
      await composer.fill('Inspect the folder')
      await activate(dialog.getByRole('button', { name: 'Send', exact: true }))
      const create = page.locator('header .new')
      try {
        await requested
        if (width !== 390) await create.focus()
      } finally {
        release.resolve()
      }
      // Only the committed assignment counts. The textarea can contain the
      // same words even before the first action response has arrived.
      await dialog.locator('.rd-preview').filter({ hasText: 'Inspect the folder' }).first().waitFor()
      await page.waitForFunction(() => document.querySelector('[aria-label="Message Iris"]')?.value === '')
      if (width !== 390) assert.equal(await create.evaluate((el) => el === document.activeElement), true)
      assert.equal(repo.tasks[0].worker, repo.workers[0].id)
      assert.equal(repo.tasks[0].title, 'Inspect the folder')
      if (width === 390) await activate(dialog.getByRole('button', { name: 'Close', exact: true }))
      await activate(page.locator('header .new'))
      await dialog.getByText('Orchard', { exact: true }).waitFor()
      assert.equal(await dialog.getByLabel('Assign to').inputValue(), repo.workers[0].id)
      await page.reload()
      await publish()
      assert.equal(await heading.innerText(), repo.name)

      // Directly opening an existing thread must still select its project.
      await selectOrbit()
      await sidebar()
      await activate(page.locator('.agent-main').filter({ hasText: 'Iris' }))
      await composer.waitFor()
      assert.equal(await heading.innerText(), repo.name)
      assert.deepEqual(actions, ['worker', 'task'])
    })
  }

  await t.test('a simulated thread cannot dock over repository-only Tasks', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, actions } = await open(1366, [demo(), repo])
    t.after(() => page.close())
    await page.locator('nav').getByText('Tasks').click()
    await page.getByRole('button', { name: 'Options for project Orbit' }).click()
    await page.getByRole('menuitem', { name: 'Add agent' }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Agent name').fill('Iris')
    await dialog.getByLabel('Role or purpose').fill('Reviewer')
    await dialog.getByText('Create agent').click()
    await dialog.getByText(/Demo · Simulated agent/).waitFor()
    assert.equal(await page.locator('header h1').innerText(), 'Orbit')
    assert.equal(repo.workers.length, 0)
    assert.deepEqual(actions, ['worker'])
  })

  await t.test('a late agent creation cannot steal a different project after dismissal', async (t) => {
    const first = makeProject('Orchard', '/fixture/orchard', 'main')
    const second = makeProject('Garden', '/fixture/garden', 'main')
    const { page, actions } = await open(1366, [first, second])
    t.after(() => page.close())
    const held = Promise.withResolvers()
    await page.route('**/api/action', async (route) => {
      await held.promise
      await route.fallback()
    })
    const dialog = page.getByRole('dialog')
    await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
    await page.locator('.empty-office').getByRole('button', { name: 'Add agent' }).click()
    await dialog.getByLabel('Agent name').fill('Alex')
    await dialog.getByLabel('Role or purpose').fill('Reviewer')
    await Promise.all([page.waitForRequest('**/api/action'), dialog.getByText('Create agent').click()])
    await page.keyboard.press('Escape')
    await page.locator('.project-name').filter({ hasText: 'Garden' }).click()
    await page.locator('header h1').getByText('Garden').waitFor()
    held.resolve()
    await page.locator('.agent-main').filter({ hasText: 'Alex' }).waitFor()
    assert.equal(await page.locator('header h1').innerText(), second.name)
    assert.equal(await dialog.count(), 0)
    assert.deepEqual(actions, ['worker'])
  })

  await t.test('opening an owner from Tasks preserves the filtered page on Back', async (t) => {
    const first = makeProject('Orchard', '/fixture/orchard', 'main')
    const second = makeProject('Garden', '/fixture/garden', 'main')
    second.workers.push({ id: 'a', name: 'Alex', role: 'Developer', skin: 1, chat: [] })
    second.tasks.push({ id: 't', worker: 'a', title: 'Inspect the cart', status: 'queued', deps: [], at: 1 })
    const { page, actions } = await open(1366, [first, second])
    t.after(() => page.close())
    await page.locator('nav').getByText('Tasks').click()
    const search = page.locator('main').getByPlaceholder('Search', { exact: true })
    await search.fill('cart')
    await page.locator('main').getByText('Inspect the cart', { exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByTitle('Open Alex').click()
    await dialog.getByLabel('Message Alex').waitFor()
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), second.id)
    await dialog.getByRole('button', { name: 'Back' }).click()
    await dialog.getByText('Inspect the cart', { exact: true }).waitFor()
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('header h1').innerText(), 'Tasks')
    assert.equal(await search.inputValue(), 'cart')
    assert.deepEqual(actions, [])
  })
})

test('first assignment drafts stay attached to their project and submission', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const assignment = (page) => page.getByRole('textbox', { name: 'First assignment', exact: true })
  const review = (page) => page.getByRole('checkbox', { name: 'Review result', exact: true })
  const expected = (page) => page.getByRole('textbox', { name: 'Expected result', exact: true })
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  const goal = 'Check how the mobile sign-in flow handles expired sessions.'
  const criteria = 'Explain the expiry message.\nInclude the next step for the user.'

  async function submit(page, repo, fields) {
    const [request] = await Promise.all([
      page.waitForRequest(
        (r) => r.url().endsWith('/api/action') && r.postDataJSON().type === 'startFirstTask',
      ),
      button(page, 'Start task').click(),
    ])
    await page.getByRole('textbox', { name: 'Message Codex', exact: true }).waitFor()
    assert.deepEqual(request.postDataJSON(), {
      type: 'startFirstTask',
      project: repo.id,
      key: repo.tasks[0].id,
      text: goal,
      expectedDefaults: projectDefaults(repo),
      ...fields,
    })
  }

  await t.test('review and criteria follow the first assignment between List and Office', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, actions } = await open(390, [repo])
    t.after(() => page.close())
    assert.equal(await review(page).isChecked(), false)
    assert.equal(await expected(page).count(), 0)
    await review(page).tap()
    const draft = '  ' + criteria + '  '
    await expected(page).fill(draft)
    assert.ok(await button(page, 'Start task').isDisabled())
    await assignment(page).fill(goal)
    for (const view of ['Office', 'List']) {
      await button(page, view).tap()
      assert.equal(await button(page, view).getAttribute('aria-pressed'), 'true')
      assert.ok(await review(page).isChecked())
      assert.equal(await expected(page).inputValue(), draft)
      assert.equal(await assignment(page).inputValue(), goal)
    }
    assert.deepEqual(actions, [])
    await submit(page, repo, { review: true, expected: criteria })
    assert.deepEqual(actions, ['startFirstTask'])
  })

  await t.test('adopting changed defaults resets a review override and keeps the outcome', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, publish, actions } = await open(1366, [repo])
    t.after(() => page.close())
    await assignment(page).fill(goal)
    await review(page).check()
    await expected(page).fill(criteria)
    // A model change still requires adopting the project's review policy.
    repo.model = 'beta'
    await publish()
    const accept = button(page, 'Use current settings')
    await accept.waitFor()
    assert.ok(await button(page, 'Start task').isDisabled())
    await expected(page).press('ControlOrMeta+Enter')
    assert.deepEqual(actions, [])
    await accept.click()
    assert.equal(await review(page).isChecked(), false)
    assert.equal(await expected(page).inputValue(), criteria)
    await submit(page, repo, { expected: criteria })
  })

  await t.test(
    'a new roster keeps an unsent prompt available for copying without assigning it',
    async (t) => {
      const repo = makeProject('Orchard', '/fixture/orchard', 'main')
      const { page, publish, actions } = await open(390, [repo])
      t.after(() => page.close())
      const prompt = assignment(page)
      await prompt.fill(goal)
      // Another tab can even submit the same words. Text alone is never a receipt.
      repo.workers.push({ id: 'other', name: 'Alex', role: 'Reviewer', skin: 1, chat: [] })
      repo.tasks.push({ id: 'other-task', worker: 'other', title: goal, status: 'queued', at: 1, deps: [] })
      await publish()
      const discard = button(page, 'Discard draft')
      await discard.waitFor()
      assert.equal(await prompt.inputValue(), goal)
      assert.ok(await prompt.isEditable())
      const edited = goal + ' Include desktop.'
      await prompt.fill(edited)
      await button(page, 'Office').tap()
      await discard.waitFor()
      assert.equal(await prompt.inputValue(), edited)
      await discard.tap()
      await prompt.waitFor({ state: 'hidden' })
      await page.reload()
      await publish()
      await button(page, 'Open Alex · Reviewer').waitFor()
      assert.equal(await prompt.count(), 0)
      assert.deepEqual(actions, [])
    },
  )

  await t.test('a delayed first assignment cannot switch projects or clear another prompt', async (t) => {
    const first = makeProject('Orchard', '/fixture/orchard', 'main')
    const second = makeProject('Garden', '/fixture/garden', 'main')
    const { page, actions } = await open(1366, [first, second])
    t.after(() => page.close())
    const held = Promise.withResolvers()
    await page.route('**/api/action', async (route) => {
      if (route.request().postDataJSON().type === 'startFirstTask') await held.promise
      await route.fallback()
    })
    const prompt = assignment(page)
    const otherGoal = 'Review the staging migration.'
    await prompt.fill(goal)
    try {
      await Promise.all([page.waitForRequest('**/api/action'), button(page, 'Start task').click()])
      await page.locator('.project-name').filter({ hasText: second.name }).click()
      await page.locator('header h1').getByText(second.name).waitFor()
      assert.equal(await prompt.inputValue(), '')
      await prompt.fill(otherGoal)
    } finally {
      held.resolve()
    }
    await page.locator('.agent-main').filter({ hasText: 'Codex' }).waitFor()
    assert.equal(await page.locator('header h1').innerText(), second.name)
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await prompt.inputValue(), otherGoal)
    assert.equal(first.tasks[0].title, goal)
    assert.equal(second.tasks.length, 0)
    assert.deepEqual(actions, ['startFirstTask'])
  })

  await t.test('changed defaults need approval and a saved task waits for a late snapshot', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, publish, actions } = await open(1366, [repo])
    t.after(() => page.close())
    const requests = []
    await page.route('**/api/action', (route) => {
      const body = route.request().postDataJSON()
      if (body.type === 'startFirstTask') {
        requests.push(body)
        if (requests.length === 1)
          return route.fulfill({ status: 400, json: { error: 'Specify the target devices.' } })
      }
      return route.fallback()
    })
    const prompt = assignment(page)
    const start = button(page, 'Start task')
    const status = page.locator('.first-assignment').getByRole('status')
    await prompt.fill(goal)
    Object.assign(repo, { model: 'beta', effort: 'medium', defaultReview: true, workerLimit: 3 })
    await publish()
    const accept = button(page, 'Use current settings')
    await accept.waitFor()
    assert.ok(await start.isDisabled())
    await prompt.press('ControlOrMeta+Enter')
    assert.equal(requests.length, 0)
    await accept.click()
    assert.equal(await prompt.inputValue(), goal)
    assert.ok(await review(page).isChecked())
    await review(page).uncheck()
    await review(page).check()
    await expected(page).fill('  \n  ')
    await start.click()
    await status.filter({ hasText: 'Specify the target devices.' }).waitFor()
    assert.deepEqual(requests[0].expectedDefaults, projectDefaults(repo))
    assert.equal(Object.hasOwn(requests[0], 'review'), false)
    assert.equal(Object.hasOwn(requests[0], 'expected'), false)
    assert.ok(await prompt.isEditable())
    const revised = goal + ' Include Android and iOS.'
    await prompt.fill(revised)

    // The write succeeds, but the immediate read fails. Wait for the stream
    // to identify the owner without offering a second launch.
    await page.route('**/api/state', (route) => route.fulfill({ status: 503 }))
    const [response] = await Promise.all([page.waitForResponse('**/api/state'), start.click()])
    assert.equal(response.status(), 503)
    await status.filter({ hasText: 'Task saved' }).waitFor()
    assert.ok(await start.isDisabled())
    assert.equal(await prompt.isEditable(), false)
    assert.equal(await button(page, 'Retry').count(), 0)
    await prompt.press('ControlOrMeta+Enter')
    await publish()
    await page.getByRole('textbox', { name: 'Message Codex', exact: true }).waitFor()
    assert.equal(requests.length, 2)
    assert.notEqual(requests[1].key, requests[0].key)
    assert.equal(requests[1].text, revised)
    assert.deepEqual(requests[1].expectedDefaults, projectDefaults(repo))
    assert.deepEqual(
      repo.tasks.map((task) => task.id),
      [requests[1].key],
    )
    assert.deepEqual(actions, ['startFirstTask'])
  })

  await t.test('retry after reload resends the exact original first assignment', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    Object.assign(repo, { defaultReview: true, workerLimit: 3, model: 'alpha', effort: 'medium' })
    const { page, publish, actions } = await open(1366, [repo])
    t.after(() => page.close())
    const requests = []
    await page.route('**/api/action', async (route) => {
      const body = route.request().postDataJSON()
      if (body.type === 'startFirstTask') {
        requests.push(body)
        if (requests.length === 1) return route.abort('connectionreset')
      }
      await route.fallback()
    })
    const prompt = assignment(page)
    const retry = button(page, 'Retry')
    assert.ok(await review(page).isChecked())
    await prompt.fill(goal)
    await expected(page).fill('  ' + criteria + '  ')
    await review(page).uncheck()
    assert.equal(await expected(page).inputValue(), '  ' + criteria + '  ')
    await button(page, 'Start task').click()
    await retry.waitFor()
    assert.equal(requests.length, 1)
    assert.ok(requests[0].key)
    assert.deepEqual(requests[0], {
      project: repo.id,
      type: 'startFirstTask',
      text: goal,
      key: requests[0].key,
      expectedDefaults: projectDefaults(repo),
      review: false,
      expected: criteria,
    })
    await page.reload()
    await publish()
    await retry.waitFor()
    assert.equal(await prompt.inputValue(), goal)
    assert.equal(await review(page).isChecked(), false)
    assert.ok(await review(page).isDisabled())
    assert.equal(await expected(page).inputValue(), criteria)
    assert.equal(await expected(page).isEditable(), false)
    assert.equal(requests.length, 1)
    await retry.click()
    await page.getByRole('textbox', { name: 'Message Codex', exact: true }).waitFor()
    assert.deepEqual(requests, [requests[0], requests[0]])
    assert.equal(repo.tasks.length, 1)
    assert.equal(repo.tasks[0].id, requests[0].key)
    assert.deepEqual(actions, ['startFirstTask'])
  })

  await t.test('discarding an unconfirmed prompt never sends a replacement or reuses its key', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, publish } = await open(1366, [repo])
    t.after(() => page.close())
    const requests = []
    await page.route('**/api/action', (route) => {
      const body = route.request().postDataJSON()
      if (body.type !== 'startFirstTask') return route.fallback()
      requests.push(body)
      return route.abort('connectionreset')
    })
    const prompt = assignment(page)
    await prompt.fill(goal)
    await button(page, 'Start task').click()
    await button(page, 'Discard draft').click()
    await page.reload()
    await publish()
    assert.equal(await prompt.inputValue(), '')
    assert.equal(requests.length, 1)
    await prompt.fill('Review only the desktop flow.')
    await button(page, 'Start task').click()
    await button(page, 'Retry').waitFor()
    assert.equal(requests.length, 2)
    assert.notEqual(requests[1].key, requests[0].key)
  })

  await t.test('a late live receipt resolves a lost response without another submission', async (t) => {
    const repo = makeProject('Orchard', '/fixture/orchard', 'main')
    const { page, publish, actions } = await open(1366, [repo])
    t.after(() => page.close())
    const requests = []
    await page.route('**/api/action', (route) => {
      const body = route.request().postDataJSON()
      if (body.type !== 'startFirstTask') return route.fallback()
      requests.push(body)
      return route.abort('connectionreset')
    })
    await assignment(page).fill(goal)
    await button(page, 'Start task').click()
    await button(page, 'Retry').waitFor()
    // The host committed the original action. Only the HTTP response was lost.
    repo.workers.push({ id: 'owner', name: 'Codex', role: 'Developer', skin: 1, chat: [] })
    repo.tasks.push({ id: requests[0].key, worker: 'owner', title: goal, status: 'queued', at: 1, deps: [] })
    await publish()
    await page.getByRole('textbox', { name: 'Message Codex', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await publish()
    await button(page, 'Open Codex · Developer').waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0)
    assert.equal(await assignment(page).count(), 0)
    assert.equal(requests.length, 1)
    assert.deepEqual(actions, [])
  })
})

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
    await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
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
      const question = page.getByRole('dialog', { name: 'New question' })
      await question.getByText(/Question source/).waitFor()
      await activate(question.getByRole('button', { name: 'Handoff', exact: true }))
      const handoff = page.getByRole('dialog', { name: 'New handoff' })
      await handoff.getByLabel('Remaining work').waitFor()
      const pip = p.workers.find((w) => w.id === 'Pip')
      pip.archived = true
      await publish()
      await handoff.getByText('Choose an available recipient.').waitFor()
      assert.ok(await handoff.getByRole('button', { name: 'Send handoff' }).isDisabled())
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
    await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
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

    await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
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

test('project groups stay local and cannot overwrite newer project defaults', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [390, 1440]) {
    await t.test(width + 'px', async () => {
      const api = makeProject('Catalog', '/fixture/catalog', 'main')
      const web = makeProject('Portal', '/fixture/portal', 'main')
      const tools = makeProject('Toolbox', '/fixture/tools', 'main')
      for (const p of [api, web]) {
        p.workers.push({ id: p.id, name: p === api ? 'June' : 'Ari', role: 'Developer', skin: 1, chat: [] })
        p.issues.push({ id: p.id, worker: p.id, kind: 'permission', title: 'Review files', at: Date.now() })
      }
      api.issues.push(
        { ...api.issues[0], id: 'open' },
        { ...api.issues[0], id: 'closed', closed: 'Resolved' },
      )
      const { page, actions, sidebar, publish } = await open(width, [api, web, tools])
      const root = page.locator('.sidebar')
      const panel = page.getByRole('dialog', { name: 'Settings' })
      const button = (name, within = page) => within.getByRole('button', { name, exact: true })
      const activate = (el) => (width === 390 ? el.tap() : el.press('Enter'))
      const settings = async (p) => {
        await sidebar()
        await activate(button('Options for project ' + p.name, root))
        await activate(page.getByRole('menuitem', { name: 'Project settings' }))
        await panel.getByText(p.cwd, { exact: true }).waitFor()
      }
      const input = panel.getByLabel('Project group', { exact: true })
      const limit = panel.getByLabel('Team size limit')
      const limitInView = () =>
        limit.evaluate((el) => {
          const box = el.getBoundingClientRect()
          return (
            document.activeElement === el &&
            document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === el
          )
        })
      const reload = button('Reload defaults', panel)
      const submit = button('Save settings', panel)
      const save = async () => {
        assert.ok(await submit.isEnabled())
        await activate(submit)
        await panel.waitFor({ state: 'detached' })
        assert.deepEqual(actions, [])
        await sidebar()
      }
      const collapse = (name) => button('Collapse project group ' + name, root)
      const expand = (name) => button('Expand project group ' + name, root)
      const groups = root.getByRole('button', { name: /^(Collapse|Expand) project group / })
      const names = () => root.locator('.project-name strong:visible').allTextContents()
      await sidebar()
      assert.equal(await groups.count(), 0)
      assert.deepEqual(await names(), ['Catalog', 'Portal', 'Toolbox'])

      // The form mixes local preferences with defaults shared by all tabs.
      await settings(api)
      await input.fill('Studio')
      await limit.fill('8')
      api.workerLimit = 4
      await publish()
      await reload.waitFor()
      assert.ok(await submit.isDisabled())
      assert.equal(await limit.inputValue(), '8')
      assert.ok(await limitInView(), 'The conflict notice must not hide the focused field')
      await activate(reload)
      assert.ok(await limitInView(), 'Reload defaults must restore focus to the field')
      assert.equal(await limit.inputValue(), '4')
      assert.equal(await input.inputValue(), 'Studio')
      await save()

      // An external update alone must never turn a local change into a limits request.
      await settings(web)
      await input.fill('Studio')
      web.workerLimit = 6
      await publish()
      await reload.waitFor()
      await save()
      await settings(tools)
      await panel.getByRole('switch', { name: 'Pin project' }).check()
      await save()
      const pinned = root.locator('.project-name').filter({ hasText: 'Toolbox' })
      assert.ok((await pinned.boundingBox()).y < (await collapse('Studio').boundingBox()).y)
      await activate(collapse('Studio'))
      const folded = expand('Studio')
      await folded.waitFor()
      assert.equal(await folded.getAttribute('aria-expanded'), 'false')
      assert.deepEqual(await names(), ['Toolbox'])
      await folded.getByText('2', { exact: true }).waitFor()
      await folded.getByText('3', { exact: true }).waitFor()
      assert.match(await folded.getAttribute('aria-description'), /2 projects.*3 open issues/)
      api.issues[0].closed = 'Resolved'
      api.issues[1].closed = 'Resolved'
      await publish()
      await folded.getByText('1', { exact: true }).waitFor()
      await page.reload()
      await publish()
      await sidebar()
      await folded.waitFor()
      assert.deepEqual(await names(), ['Toolbox'])

      await page.keyboard.press('ControlOrMeta+k')
      const palette = page.getByRole('dialog', { name: 'Quick search' })
      await button('Projects', palette).press('Enter')
      await palette.getByRole('combobox').fill('Studio')
      const results = palette.getByRole('option')
      await results.filter({ hasText: 'Toolbox' }).waitFor({ state: 'detached' })
      await results.filter({ hasText: 'Portal' }).waitFor()
      assert.deepEqual((await results.locator('strong').allTextContents()).sort(), ['Catalog', 'Portal'])
      await activate(results.filter({ hasText: 'Portal' }))
      await page.locator('header h1').filter({ hasText: 'Portal' }).waitFor()
      await sidebar()
      await collapse('Studio').waitFor()
      assert.equal(await collapse('Studio').getAttribute('aria-expanded'), 'true')
      await settings(web)
      assert.equal(await limit.inputValue(), '6')
      assert.equal(await input.inputValue(), 'Studio')
      await input.fill('')
      await save()
      await activate(collapse('Studio'))
      await folded.waitFor()
      assert.deepEqual(await names(), ['Toolbox', 'Portal'])
      await activate(folded)
      await settings(api)
      await input.fill('__proto__')
      await save()
      assert.equal(await collapse('Studio').count(), 0)
      await activate(collapse('__proto__'))
      await expand('__proto__').waitFor()
      assert.deepEqual(await names(), ['Toolbox', 'Portal'])
      await activate(expand('__proto__'))
      await settings(api)
      await input.fill('')
      await save()
      assert.equal(await groups.count(), 0)
      assert.deepEqual(await names(), ['Toolbox', 'Catalog', 'Portal'])
      await page.close()
    })
  }
})

test('Overview, Office, Inbox and Next agree on each decision across projects', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [1280, 390]) {
    await t.test(width + 'px', async (t) => {
      function project(name, names) {
        const p = makeProject(name, '/fixture/' + name, 'main')
        p.workers = names.map((id, skin) => ({ id, name: id, skin, role: 'Developer', chat: [] }))
        p.tasks = names.map((worker) => ({
          id: worker,
          worker,
          title: worker + ' assignment',
          status: 'blocked',
          deps: [],
          at: 1,
        }))
        return p
      }
      const permission = (worker, at) => ({
        id: 'ask',
        worker,
        task: worker,
        kind: 'permission',
        title: 'Allow this command?',
        reason: 'npm test',
        at,
      })
      const beacon = project('Beacon', ['Maya', 'Iris', 'Noah', 'Jun', 'Sol', 'Pip'])
      const mobile = project('Mobile', ['Ari', 'Zoe'])
      const docs = project('Docs', ['Bea', 'Will'])
      const [lead, child, client, qa] = beacon.tasks
      lead.status = 'working'
      beacon.workers[0].lead = true
      beacon.workers[0].run = { turn: 'turn', task: lead.id }
      child.parent = lead.id
      Object.assign(client, { status: 'waiting', deps: [child.id] })
      Object.assign(qa, { status: 'waiting', deps: [client.id] })
      beacon.issues = [
        permission('Iris', 20),
        {
          id: 'done',
          worker: 'Iris',
          task: 'Iris',
          kind: 'question',
          title: 'Older response',
          at: 2,
          closed: 'Yes',
        },
      ]
      mobile.tasks[1].deps = ['Ari']
      mobile.tasks.push({ ...mobile.tasks[1], id: 'preview', title: 'Refresh Android preview' })
      mobile.issues = [permission('Ari', 30)]
      docs.issues = [
        { id: 'review', worker: 'Bea', task: 'Bea', kind: 'review', title: 'Review notes', at: 1 },
        {
          id: 'done',
          worker: 'Will',
          task: 'Will',
          kind: 'review',
          title: 'Newer response',
          at: 10,
          closed: 'Accepted',
        },
      ]
      const projects = [beacon, mobile, docs]
      const { page, actions, sidebar, publish } = await open(width, projects)
      t.after(() => page.close())
      const activate = (el) => (width === 390 ? el.tap() : el.press('Enter'))
      const nav = async (name) => {
        await sidebar()
        await activate(page.locator('nav button').filter({ hasText: name }))
      }
      const dialog = page.getByRole('dialog')
      const approval = dialog.getByRole('button', { name: 'Allow once' })
      const summary = dialog.locator('summary').filter({ hasText: '3 downstream tasks' })
      const close = () => page.keyboard.press('Escape')
      if (width === 1280) {
        const card = page.locator('.attention-card')
        assert.match(await card.innerText(), /Iris.*3 downstream tasks/s)
        await activate(card)
        await approval.waitFor()
        await close()
      }
      await nav('Overview')
      const top = page.getByRole('region', { name: 'Needs you' }).locator('.ov-main').first()
      assert.match(await top.innerText(), /Beacon · Iris.*3 downstream tasks/s)
      await activate(top)
      await approval.waitFor()
      assert.match(await summary.innerText(), /Maya, Noah, Jun/)
      assert.ok(await approval.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight))
      await activate(summary)
      const affected = dialog.locator('details[open]').filter({ hasText: 'downstream tasks' })
      assert.match(
        await affected.innerText(),
        /Maya · Delegated to Iris.*Noah · Depends on Iris.*Jun · Depends on Noah/s,
      )
      await activate(affected.getByRole('button', { name: /Jun assignment/ }))
      await dialog.getByText('Jun assignment', { exact: true }).first().waitFor()
      await activate(dialog.getByRole('button', { name: 'Back', exact: true }))
      await approval.waitFor()
      await close()
      await nav('Inbox')
      const rows = page.locator('.decision-row')
      assert.match(await rows.first().innerText(), /Beacon · Iris.*3 downstream tasks · Maya, Noah, Jun/s)
      assert.match(await rows.nth(1).innerText(), /Mobile · Ari.*2 downstream tasks · Zoe/s)
      const search = page.getByRole('searchbox')
      await search.fill('Mobile')
      assert.equal(await rows.count(), 1)
      await search.blur()
      await page.keyboard.press('Control+Shift+J')
      await summary.waitFor()
      await dialog.getByText('/fixture/Beacon', { exact: true }).waitFor()
      await close()
      assert.equal(await search.inputValue(), 'Mobile')
      await search.clear()
      await activate(page.getByRole('button', { name: 'Resolved', exact: true }))
      assert.deepEqual(await rows.locator('strong').allInnerTexts(), ['Newer response', 'Older response'])
      await activate(page.getByRole('button', { name: 'Open', exact: true }))
      beacon.issues[0].closed = 'Declined'
      await publish()
      await rows.first().filter({ hasText: 'Mobile' }).waitFor()
      await page.keyboard.press('Control+Shift+J')
      await dialog.getByText('/fixture/Mobile', { exact: true }).waitFor()
      await close()
      const orbit = demo()
      projects.splice(0, projects.length, orbit)
      await publish()
      await rows.filter({ hasText: orbit.issues[0].title }).waitFor()
      await page.keyboard.press('Control+Shift+J')
      await dialog.getByText(orbit.issues[0].title, { exact: true }).first().waitFor()
      assert.deepEqual(actions, [])
    })
  }
})

test('Next routes around a stopping request without hiding it or skipping a paused project', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [1280, 390]) {
    await t.test(width + 'px', async (t) => {
      function pending(name, request) {
        const p = makeProject(name, '/fixture/' + name, 'main')
        p.workers = [
          {
            id: 'api',
            name: 'Ari',
            skin: 0,
            role: 'Developer',
            chat: [],
            run: { turn: 'turn', task: 'build' },
          },
        ]
        p.tasks = [{ id: 'build', worker: 'api', title: 'Build catalog', status: 'blocked', deps: [], at: 1 }]
        p.issues = [
          {
            id: 'ask',
            worker: 'api',
            task: 'build',
            kind: 'permission',
            title: 'Allow tests?',
            reason: 'npm test',
            request,
            at: 5,
          },
        ]
        return p
      }
      const beacon = pending('Beacon', 0)
      const mobile = pending('Mobile', 1)
      // A stop timeout leaves the original provider request open for inspection.
      const run = beacon.workers[0].run
      Object.assign(run, { stop: 'cancel', stopIssue: 'hold' })
      beacon.issues.unshift({
        id: 'hold',
        kind: 'stop',
        worker: 'api',
        task: 'build',
        turn: run.turn,
        title: 'Codex did not confirm the stop',
        at: 10,
      })
      beacon.tasks.push({
        id: 'release',
        worker: 'api',
        title: 'Publish catalog',
        status: 'waiting',
        deps: ['build'],
        at: 2,
      })
      mobile.paused = true
      mobile.workers[0].queuePaused = true
      const { page, publish, actions, sidebar } = await open(width, [beacon, mobile])
      t.after(() => page.close())
      const dialog = page.getByRole('dialog')
      const button = (name) => dialog.getByRole('button', { name, exact: true })
      const close = () => page.keyboard.press('Escape')
      const next = () => page.keyboard.press('Control+Shift+J')
      await sidebar()
      await page.locator('nav button').filter({ hasText: 'Inbox' }).press('Enter')
      const rows = page.locator('.decision-row')
      await rows.filter({ hasText: 'Beacon' }).filter({ hasText: 'Allow tests?' }).press('Enter')
      await button('Review stop').waitFor()
      assert.ok(await button('Allow once').isHidden())
      await close()
      assert.equal(await rows.count(), 3)
      const mobilePermission = async () => {
        const checkout = dialog.locator('.permission-origin code')
        await checkout.waitFor()
        assert.equal(await checkout.innerText(), '/fixture/Mobile')
        assert.ok(await button('Allow once').isEnabled())
        await close()
      }
      await next()
      await mobilePermission()
      await page.locator('.inbox-attention').press('Enter')
      const selected = dialog.locator('.ac-preview[aria-pressed=true]')
      assert.match(await selected.innerText(), /Mobile/)
      await dialog.getByRole('button', { name: /Catch up/ }).press('Enter')
      const filter = dialog.getByRole('searchbox', { name: 'Search updates' })
      await filter.fill('release')
      await next()
      assert.equal(await filter.inputValue(), 'release')
      await button('2 permissions').press('Enter')
      await mobilePermission()
      mobile.issues[0].closed = 'Decline'
      await publish()
      await rows.filter({ hasText: 'Mobile' }).waitFor({ state: 'hidden' })
      await next()
      await button('Retry interrupt').waitFor()
      assert.ok(await button('Allow once').isHidden())
      await close()
      await page.locator('.inbox-attention').press('Enter')
      assert.match(await selected.innerText(), /Codex did not confirm the stop/)
      // The count and explicit permission shortcut still include the held request.
      await button('1 permission').press('Enter')
      await button('Review stop').waitFor()
      assert.deepEqual(actions, [])
    })
  }
})

test('Show in Office follows a specific live agent from chat or the sidebar and keeps drafts local', async (t) => {
  const open = await fixture(t)
  if (!open) return
  for (const width of [1440, 390, 320])
    await t.test(width + 'px', async (t) => {
      const first = makeProject('Orchard', '/fixture/orchard', 'main')
      const second = makeProject('Harbor', '/fixture/harbor', 'main')
      const agent = { id: 'same', name: 'Ari', role: 'Orchard API', skin: 2, chat: [] }
      first.workers.push(agent)
      for (let i = 0; i < 17; i++)
        second.workers.push({ id: 'w' + i, name: 'Agent ' + i, role: 'Reviewer', skin: i % 5, chat: [] })
      second.workers.push(
        { ...agent, role: 'Harbor UI' },
        { ...agent, id: 'old', name: 'Past agent', archived: true },
      )
      second.tasks.push({
        worker: 'w0',
        id: 'spec',
        title: 'Define scope',
        status: 'queued',
        deps: [],
        at: Date.now(),
      })
      second.missions = [{ id: 'launch', goal: 'Launch', at: Date.now(), steps: [{ task: 'spec' }] }]
      const { page, sidebar, title, actions, publish } = await open(width, [first, second])
      t.after(() => page.close())
      const mobile = width < 700
      // Even at storage quota, navigation must finish and in-memory drafts must survive it.
      if (width === 320) {
        await page.setViewportSize({ width, height: 568 })
        await page.evaluate(() => {
          const save = Storage.prototype.setItem
          Storage.prototype.setItem = function (key, value) {
            if (key.startsWith('relay:draft:') || key === 'relay:view')
              throw new DOMException('Full', 'QuotaExceededError')
            return save.call(this, key, value)
          }
        })
      }
      const activate = (el) => (mobile ? el.tap() : el.press('Enter'))
      const chat = page.getByRole('dialog', { name: 'Thread with Ari' })
      const composer = chat.getByRole('textbox', { name: 'Message Ari' })
      const show = chat.getByRole('button', { name: 'Show in Office' })
      const desk = async (project, role) => {
        await chat.waitFor({ state: 'detached' })
        const target = page.getByRole('button', { name: 'Open Ari · ' + role, exact: true })
        await page.waitForFunction(() =>
          document.activeElement?.matches('.station[data-located] .select-agent'),
        )
        assert.ok(
          await target.evaluate((el) => {
            const box = el.getBoundingClientRect()
            const area = document.querySelector('.pan').getBoundingClientRect()
            const bar = document.querySelector('.zoom').getBoundingClientRect()
            return (
              document.activeElement === el &&
              box.top >= area.top - 1 &&
              box.bottom < bar.top &&
              box.left >= area.left - 1 &&
              box.right <= area.right + 1 &&
              el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
            )
          }),
        )
        assert.equal(await page.locator('header h1').textContent(), project.name)
        assert.equal(await page.evaluate(() => localStorage.getItem('relay:project')), project.id)
        assert.equal(await page.locator('.office-traffic').count(), 0)
        return target
      }
      const fromSidebar = async (project) => {
        await sidebar()
        const row = page
          .locator('.side-project')
          .filter({ has: page.locator('.project-name').filter({ hasText: project.name }) })
        const menu = row.getByRole('button', { name: 'Options for agent Ari' })
        if (!mobile && project === first) {
          await menu.focus()
          await page.waitForFunction(() => !!window.releaseRoom)
          await page.evaluate(() => window.releaseRoom())
          // Let React apply the deferred room measurement before pressing Enter.
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
          assert.ok(await menu.evaluate((el) => el === document.activeElement))
        }
        await activate(menu)
        const item = page.getByRole('menuitem', { name: 'Show in Office' })
        if (mobile) return item.tap()
        for (let n = 0; n < 6 && !(await item.evaluate((el) => el === document.activeElement)); n++)
          await page.keyboard.press('ArrowDown')
        assert.ok(await item.evaluate((el) => el === document.activeElement))
        await page.keyboard.press('Enter')
      }
      const fromChat = async () => {
        await activate(chat.getByTitle('Thread options'))
        if (!mobile) {
          await page.keyboard.press('Tab')
          assert.ok(await show.evaluate((el) => el === document.activeElement))
        }
        await activate(show)
      }
      // A single-worker office has no local finder, but is still a destination.
      await activate(title('List'))
      await activate(page.locator('.thread-item button.inline').filter({ hasText: 'Ari' }))
      await composer.fill('Unsent Orchard instructions')
      if (width === 320) await chat.getByText('Draft in memory', { exact: true }).waitFor()
      await fromChat()
      const orchard = await desk(first, 'Orchard API')
      await activate(orchard)
      assert.equal(await composer.inputValue(), 'Unsent Orchard instructions')
      await activate(chat.getByRole('button', { name: 'Close', exact: true }))

      // Identical display name and local thread ID in a different project.
      await activate(title('List'))
      await page.getByRole('searchbox').fill('No match')
      await fromSidebar(second)
      const harbor = await desk(second, 'Harbor UI')
      assert.ok((await harbor.boundingBox()).width >= 140)
      // A fresh snapshot may rearrange desks. Only the original request should move focus.
      await title('List').focus()
      second.workers[0].name = 'Anya'
      await publish()
      await page.getByRole('button', { name: 'Open Anya · Reviewer', exact: true }).waitFor()
      assert.ok(await title('List').evaluate((el) => el === document.activeElement))
      await activate(harbor)
      assert.equal(await composer.inputValue(), '')
      await composer.fill('Unsent Harbor instructions')
      await fromChat()
      await desk(second, 'Harbor UI')

      // A chat outside the current mission still has its own desk. Revealing it
      // must not reassign it to the selected mission or change the filter.
      await activate(title('List'))
      const mission = page.getByRole('combobox', { name: 'Mission filter' })
      await mission.selectOption('launch')
      // Delay only the Office resize caused by closing the docked chat.
      if (!mobile)
        await page.evaluate(() => {
          window.ResizeObserver = class extends ResizeObserver {
            constructor(callback) {
              super((entries, observer) => {
                if (window.deferRoom && entries[0].target.matches('.pan')) {
                  window.releaseRoom = () => {
                    window.deferRoom = false
                    callback(entries, observer)
                  }
                } else callback(entries, observer)
              })
            }
          }
        })
      await fromSidebar(second)
      const outside = await desk(second, 'Harbor UI')
      assert.equal(await mission.inputValue(), 'launch')
      assert.match(await outside.getAttribute('aria-description'), /Outside this mission/)
      await activate(outside)
      assert.equal(await composer.inputValue(), 'Unsent Harbor instructions')
      if (!mobile)
        await page.waitForFunction(() => {
          const pan = document.querySelector('.pan')
          if (pan.clientWidth !== pan.firstElementChild.clientWidth) return false
          window.deferRoom = true
          return true
        })
      await fromChat()
      await desk(second, 'Harbor UI')
      await fromSidebar(first)
      await desk(first, 'Orchard API')
      await activate(orchard)
      assert.equal(await composer.inputValue(), 'Unsent Orchard instructions')

      agent.archived = true
      await publish()
      await activate(chat.getByTitle('Thread options'))
      assert.equal(await show.count(), 0)
      await chat.getByRole('button', { name: 'Restore thread' }).waitFor()
      assert.deepEqual(actions, [])
    })
})

test('Orbit plays only the selected sample and inspects its saved receipt without sending', async (t) => {
  const open = await fixture(t)
  if (!open) return
  const p = demo()
  const original = p.messages.find((m) => m.from === 'Fern' && m.to === 'Nova')
  // Neither a newer handoff nor the opposite route direction should override
  // the history reference for the sample.
  p.messages.unshift(
    { ...original, id: 'back', from: 'Nova', to: 'Fern', text: 'Reverse path', at: Date.now() + 1 },
    { ...original, id: 'later', text: 'A newer handoff', at: Date.now() },
  )
  const { page, actions, title, publish } = await open(1280, [p])
  const play = page.getByRole('button', { name: 'Play sample handoff' })
  const flight = page.locator('.orbit-flight')
  const dialog = page.getByRole('dialog')
  const still = async () => {
    assert.equal(await flight.count(), 0)
    assert.equal(await page.locator('.office-traffic').count(), 0)
  }
  const receipt = async () => {
    await dialog.getByText(original.text, { exact: true }).waitFor()
    await dialog.getByText(original.files, { exact: true }).waitFor()
    await dialog.getByText(original.remaining, { exact: true }).waitFor()
    await dialog.getByText(/Nova received this handoff/).waitFor()
    await still()
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await title('Office').click()
  await play.waitFor()
  await still()
  const blocked = page.getByRole('button', { name: /Pip is waiting on Bolt/ })
  await blocked.waitFor()
  await play.press('Enter')
  const arrow = flight.locator('circle')
  await arrow.waitFor()
  assert.equal(await arrow.evaluate((el) => getComputedStyle(el).animationDirection), 'reverse')
  assert.equal(await page.locator('.office-traffic').count(), 0)
  assert.equal(
    await page.locator('.routes *').evaluateAll((els) => els.flatMap((el) => el.getAnimations()).length),
    0,
  )
  await blocked.waitFor()
  await publish()
  await receipt()

  await play.click()
  await flight.waitFor()
  await title('List').click()
  await title('Office').click()
  await play.waitFor()
  await still()
  await play.click()
  await flight.waitFor()
  await page.keyboard.press('Escape')
  await still()
  await play.click()
  await flight.waitFor()
  const events = p.events
  p.events = []
  await publish()
  await page.locator('.orbit-handoff').waitFor({ state: 'detached' })
  await still()
  p.events = events
  await publish()
  await play.waitFor()
  await still()
  assert.equal(await dialog.count(), 0)

  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await play.click()
  await still()
  await receipt()
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.evaluate(() => {
    localStorage.setItem('relay:prefs', JSON.stringify({ motion: false }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'relay:prefs' }))
  })
  await page.locator('html[data-motion=off]').waitFor()
  await play.press('Enter')
  await still()
  await receipt()
  p.demo = false
  await publish()
  await page.locator('.orbit-handoff').waitFor({ state: 'detached' })
  await still()
  assert.deepEqual(actions, [])
})
