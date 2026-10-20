import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { presentProject } from '../server/workspace-tools.mjs'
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

async function overview(t, projects, width = 390) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Overview checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width, height: 780 } })
  page.setDefaultTimeout(3000)
  const snapshot = { projects, online: true, signedIn: true }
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
  return { page, calls, errors, snapshot }
}

test('Overview keeps the queued task primary and opens its paused reply without resuming', async (t) => {
  const other = project('Library')
  const p = project('Garden')
  const app = await overview(t, [other, p])
  if (!app) return
  const { page, calls, errors, snapshot } = app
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

test('Overview distinguishes same-title tasks by current queue position at 320px', async (t) => {
  const p = project('Garden')
  p.messages = []
  const [task] = p.tasks
  task.title = 'Publish guide ' + 'with release notes '.repeat(12)
  task.expected = 'Check the first edition'
  const other = { ...task, id: 'second', expected: 'Check the next edition', at: 2 }
  p.tasks.push(other, { ...task, id: 'ship', title: 'Release notes', at: 3 })
  const initial = presentProject(p)
  const app = await overview(t, [initial], 320)
  if (!app) return
  const { page, snapshot, calls, errors } = app
  const card = page.getByRole('article', { name: p.name })
  await card.getByRole('button', { name: 'Show 2 more' }).press('Enter')
  const second = card.getByRole('button', { name: /Queue position 2 of 3 · Publish guide/ })
  const titles = card.getByRole('button', { name: /Publish guide/ })
  await titles.nth(1).and(second).waitFor()
  // Overview sorts by age. Moving the newer task ahead should relabel both rows.
  p.tasks.splice(0, 2, other, task)
  const updated = presentProject(p)
  snapshot.projects = [updated]
  await page.evaluate((s) => window.publish(s), snapshot)
  await titles.first().and(second).waitFor()
  await second.scrollIntoViewIfNeeded()
  assert.ok(
    await second.locator('strong').evaluate((el) => {
      const prefix = 'Queue position 2 of 3'
      if (!el.textContent.startsWith(prefix)) return false
      const range = document.createRange()
      range.setStart(el.firstChild, 0)
      range.setEnd(el.firstChild, prefix.length)
      const box = el.getBoundingClientRect()
      return [...range.getClientRects()].every(
        (r) => r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.bottom <= box.bottom + 1,
      )
    }),
  )
  await second.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByText('Queue position 2 of 3', { exact: true }).waitFor()
  await dialog.getByText(task.expected, { exact: true }).waitFor()
  assert.deepEqual(calls, [])
  await dialog.getByRole('button', { name: 'Resume agent queue' }).press('Enter')
  await dialog.getByText(/Resume saved/).waitFor()
  assert.equal(calls.length, 1)
  const [{ key, ...action }] = calls
  assert.notEqual(updated.tasks[1].resumeQueueVersion, initial.tasks[0].resumeQueueVersion)
  assert.ok(key)
  assert.deepEqual(action, {
    type: 'resumeTaskQueue',
    project: p.id,
    worker: task.worker,
    id: task.id,
    expectedVersion: updated.tasks[1].resumeQueueVersion,
  })
  assert.deepEqual(errors, [])
})

test('project cards identify the exact question and paused return with duplicate names', async (t) => {
  const p = project('Garden')
  const [asker, specialist] = p.workers
  asker.name = specialist.name = 'Alex'
  p.workers.push({ ...asker, id: 'other', queuePaused: false })
  const [reply, question] = p.messages
  const [task] = p.tasks
  task.context = 'PRIVATE CONTEXT'
  task.status = 'waiting'
  asker.queuePaused = false
  p.messages = [{ ...question, state: 'received', actedAt: undefined, result: undefined }]
  const app = await overview(t, [p], 320)
  if (!app) return
  const { page, snapshot, calls, errors } = app
  const publish = async () => page.evaluate((s) => window.publish(s), snapshot)
  const card = page.getByRole('article', { name: p.name })
  const primary = card.getByRole('button', { name: /Publish Garden guide/ })
  const avatar = card.getByTitle('Open Alex · author thread in Garden')
  await primary.waitFor()
  assert.match(await primary.innerText(), /Waiting for reply[\s\S]*Alex · author → Alex · viewer/)
  assert.equal(await avatar.count(), 1)
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const dialog = page.getByRole('dialog')
  await card.getByRole('button', { name: 'Open question' }).press('Enter')
  await dialog.getByText(question.text, { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  const q = p.messages[0]
  q.state = 'sent'
  delete q.receivedAt
  await publish()
  await primary.getByText('Awaiting delivery').waitFor()
  specialist.queuePaused = true
  await publish()
  await primary.getByText('Recipient queue paused').waitFor()
  await card.getByRole('button', { name: 'Open recipient' }).waitFor()
  specialist.queuePaused = false
  for (const overrides of [
    { activityStale: true },
    { workers: [asker, { ...specialist, archived: true }] },
    { workers: [...p.workers, { ...asker }] },
    { messages: [q, { ...q }] },
    { messages: [q, reply] },
    { messages: [{ ...q, senderAttempt: 'gone' }] },
  ]) {
    snapshot.projects = [{ ...p, ...overrides }]
    await publish()
    await card.getByText('Exchange unverified').waitFor()
    assert.equal(
      await card.getByRole('button', { name: /Open question|Open recipient|thread in Garden/ }).count(),
      0,
    )
    assert.doesNotMatch(await card.innerText(), /Alex|Release Garden|PRIVATE/)
  }
  task.status = 'queued'
  asker.queuePaused = true
  p.messages = [reply, question]
  p.workers.reverse()
  snapshot.projects = [p]
  await publish()
  await card.getByRole('button', { name: 'Open reply' }).waitFor()
  assert.match(await primary.innerText(), /Agent queue paused[\s\S]*Alex · viewer → Alex · author/)
  assert.doesNotMatch(await primary.innerText(), /Ship Garden|PRIVATE/)
  // Archiving the author after answering leaves the return in the asker's queue.
  specialist.archived = true
  delete reply.resumeVersion
  const archived = presentProject(p)
  assert.ok(archived.messages.find((m) => m.id === reply.id).resumeVersion)
  snapshot.projects = [archived]
  await publish()
  await card.getByText('2 agents', { exact: true }).waitFor()
  assert.match(await primary.innerText(), /Agent queue paused[\s\S]*Alex · viewer → Alex · author/)
  assert.equal(await avatar.count(), 1)
  await card.getByRole('button', { name: 'Open reply' }).press('Enter')
  await dialog.getByText(reply.text, { exact: true }).waitFor()
  assert.ok(await dialog.getByRole('button', { name: 'Resume agent queue' }).isEnabled())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  specialist.archived = false
  reply.createdByUser = true
  snapshot.projects = [presentProject(p)]
  await publish()
  await primary.getByText(/You replied on behalf of Alex · viewer/).waitFor()
  await avatar.press('Enter')
  await dialog.getByRole('textbox', { name: 'Message Alex · author' }).waitFor()
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
