import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// IDs overlap between projects. The reply and its question must resolve locally.
function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.workers = ['author', 'reviewer'].map((id, skin) => ({
    id,
    name: id,
    role: 'Developer',
    skin,
    chat: [],
    queuePaused: id === 'author',
  }))
  const task = {
    id: 'guide',
    worker: 'author',
    title: 'Publish ' + name + ' guide',
    at: 1,
    deps: [],
    status: 'queued',
  }
  const question = {
    id: 'question',
    kind: 'question',
    from: 'author',
    to: 'reviewer',
    task: task.id,
    text: 'Release ' + name + ' today?',
    state: 'acted',
    at: 2,
    receivedAt: 3,
    actedAt: 4,
    result: 'Ship ' + name,
  }
  const reply = {
    id: 'answer',
    kind: 'message',
    from: 'reviewer',
    to: 'author',
    text: question.result,
    state: 'sent',
    at: 4,
    replyTo: question.id,
    resume: task.id,
    resumeVersion: 'a'.repeat(64),
  }
  p.tasks = [task]
  p.messages = [reply, question]
  return p
}

test('Overview keeps the queued task primary and opens its paused reply without resuming', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Overview checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 780 } })
  page.setDefaultTimeout(3000)
  const other = project('Library')
  const p = project('Garden')
  const snapshot = { projects: [other, p], online: true, signedIn: true }
  const calls = []
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path === '/api/action') {
      calls.push(request.postDataJSON())
      return route.fulfill({ json: { result: [] } })
    }
    errors.push(path)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    localStorage.setItem('relay:project', initial.projects[0].id)
    window.EventSource = class {
      set onmessage(handler) {
        window.publish = (s) => handler({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const card = page.getByRole('article', { name: p.name })
  const primary = card.getByRole('button', { name: /Publish Garden guide/ })
  await primary.waitFor()
  const link = card.getByRole('button', { name: 'Open reply', exact: true })
  assert.equal(await link.count(), 1, await card.innerText())
  // A second possible answer invalidates this shortcut, not the other project's.
  p.messages.push({ ...p.messages[0], id: 'other-answer' })
  await page.evaluate((state) => window.publish(state), snapshot)
  await link.waitFor({ state: 'detached' })
  await page.getByRole('article', { name: other.name }).getByRole('button', { name: 'Open reply' }).waitFor()
  p.messages.pop()
  await page.evaluate((state) => window.publish(state), snapshot)
  const dialog = page.getByRole('dialog')
  await link.press('Enter')
  await dialog.getByText('Ship Garden', { exact: true }).waitFor()
  await dialog.getByText('Release Garden today?', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'View original question' }).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Resume agent queue' }).isEnabled())
  assert.deepEqual(calls, [])
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await primary.press('Space')
  await dialog.getByText('Publish Garden guide', { exact: true }).waitFor()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
