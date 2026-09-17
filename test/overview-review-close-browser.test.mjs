import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(id) {
  const worker = 'owner'
  const result = 'Added contract tests.'
  const attempt = { id: 'submission', worker, turn: 'turn', startedAt: 2, endedAt: 3, status: 'completed' }
  const task = {
    id: 'api',
    worker,
    title: 'Define API',
    at: 1,
    assignmentVersion: 'v1',
    deps: [],
    expected: 'Cover requests',
    status: 'blocked',
    review: true,
    result,
    attempts: [attempt],
  }
  const issue = {
    id: 'review',
    worker,
    task: task.id,
    kind: 'review',
    title: 'Check contract',
    at: 4,
    result,
  }
  return {
    id,
    name: id,
    cwd: '/fixture/' + id,
    branch: 'main',
    notes: [],
    messages: [],
    events: [],
    workers: [{ id: worker, name: 'Ari', role: 'Engineer', skin: 1, chat: [] }],
    issues: [issue],
    tasks: [task],
  }
}

test('Overview closes only the locally accepted review across snapshot orderings', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for review closure tests')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const html = '<link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>'
  async function fixture(t) {
    const api = project('API')
    const web = { ...project('Web'), issues: [], tasks: [] }
    const state = { projects: [web, api], online: true, signedIn: true }
    const [issue] = api.issues
    const [task] = api.tasks
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(3500)
    const sent = Promise.withResolvers()
    const reply = Promise.withResolvers()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    t.after(async () => {
      reply.resolve({ status: 409, json: { error: 'Already resolved' } })
      await page.close()
      assert.deepEqual(errors, [])
    })
    await page.route('**/*', async (route) => {
      const req = route.request()
      const path = new URL(req.url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: html })
      if (path === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: output('.js') })
      if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
      if (path === '/relay.svg') return route.fulfill({ status: 204 })
      if (path === '/api/state') return route.fulfill({ json: state })
      if (path === '/api/action') {
        const data = req.postDataJSON()
        if (data.type === 'history') return route.fulfill({ json: { result: [] } })
        sent.resolve(data)
        return route.fulfill(await reply.promise)
      }
      errors.push(path)
      return route.abort()
    })
    await page.addInitScript((initial) => {
      localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
      localStorage.setItem('relay:project', 'Web')
      window.EventSource = class {
        set onmessage(handler) {
          window.publish = (s) => handler({ data: JSON.stringify(s) })
          window.publish(initial)
        }
        close() {}
      }
    }, state)
    await page.goto('https://relay.invalid/')
    const publish = () => page.evaluate((s) => window.publish(s), state)
    const dialog = page.getByRole('dialog')
    const button = (name) => dialog.getByRole('button', { name, exact: true })
    await page
      .getByRole('region', { name: 'Needs you' })
      .locator('.ov-main')
      .filter({ hasText: issue.title })
      .click()
    const feedback = dialog.getByRole('textbox', { name: 'Request changes' })
    const receipt = dialog.getByRole('heading', { name: 'Review receipt', exact: true })
    async function accept() {
      await button('Accept result').click()
      const { project, type, id, answer } = await sent.promise
      assert.deepEqual([project, type, id, answer], ['API', 'resolve', 'review', 'Accept result'])
    }
    async function accepted(attempt = 'submission') {
      task.status = 'completed'
      issue.closed = 'Accept result'
      issue.acceptance = { at: 5, attempt, decisions: [] }
      await publish()
    }
    function release(success = true) {
      api.name = 'API refreshed'
      reply.resolve(
        success ? { json: { result: true } } : { status: 409, json: { error: 'Already resolved' } },
      )
    }
    return { page, api, task, issue, dialog, button, feedback, receipt, accept, accepted, publish, release }
  }

  await t.test('a receipt snapshot can replace an empty editor before its POST succeeds', async (t) => {
    const { accept, accepted, receipt, publish, dialog, release } = await fixture(t)
    await accept()
    await accepted()
    await receipt.waitFor()
    await publish()
    await publish()
    release()
    await dialog.waitFor({ state: 'hidden' })
  })
  await t.test('success can precede the receipt snapshot', async (t) => {
    const { accept, accepted, dialog, release } = await fixture(t)
    await accept()
    release()
    await dialog.waitFor({ state: 'hidden' })
    await accepted()
    assert.equal(await dialog.count(), 0)
  })

  await t.test('a different tab resolving the review leaves the receipt visible on rejection', async (t) => {
    const { page, accept, accepted, receipt, release } = await fixture(t)
    await accept()
    await accepted()
    await receipt.waitFor()
    release(false)
    await page.getByText('Already resolved', { exact: true }).waitFor()
    assert.ok(await receipt.isVisible())
  })

  await t.test('a manually opened receipt above a covered issue survives its late response', async (t) => {
    const { accept, accepted, button, dialog, receipt, release, page } = await fixture(t)
    await accept()
    await button('Open task').click()
    await accepted()
    await button('View review receipt').click()
    await receipt.waitFor()
    release()
    await dialog
      .locator('.rd-head')
      .getByText(/API refreshed/)
      .waitFor()
    assert.ok(await receipt.isVisible())
    assert.equal(await page.locator('.panel-issue').count(), 2)
    await button('Back').click()
    await button('View review receipt').waitFor()
  })

  await t.test('a different attempt using the same result and issue ID stays open', async (t) => {
    const { accept, accepted, receipt, release, dialog, task } = await fixture(t)
    await accept()
    task.attempts.push({ ...task.attempts[0], id: 'replacement' })
    await accepted('replacement')
    await receipt.waitFor()
    release()
    await dialog
      .locator('.rd-head')
      .getByText(/API refreshed/)
      .waitFor()
    assert.ok(await receipt.isVisible())
  })

  await t.test(
    'an intervening feedback edit prevents dismissal even when the receipt prunes it',
    async (t) => {
      const { accept, accepted, feedback, receipt, release, dialog } = await fixture(t)
      await accept()
      await feedback.fill('A newer edit')
      await accepted()
      await receipt.waitFor()
      release()
      await dialog
        .locator('.rd-head')
        .getByText(/API refreshed/)
        .waitFor()
      assert.ok(await receipt.isVisible())
    },
  )
})
