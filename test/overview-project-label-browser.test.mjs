import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

// Two checkouts share their display name and all local IDs. Only the
// project distinguishes these questions, including after one is resolved.
function project(id, version) {
  const p = makeProject('API', '/private/' + id + '/API', 'main')
  p.id = id
  p.workers = ['asker', 'expert'].map((id, skin) => ({
    id,
    name: 'Sam',
    skin,
    role: 'Writer',
    chat: [],
  }))
  p.tasks = [
    {
      id: 'task',
      title: 'Publish guide',
      worker: 'asker',
      deps: [],
      status: 'waiting',
      at: 1,
      assignmentVersion: version.repeat(32),
    },
  ]
  p.messages = [
    {
      id: 'question',
      kind: 'question',
      text: 'Which endpoint?',
      task: 'task',
      from: 'asker',
      to: 'expert',
      at: 2,
      state: 'received',
      receivedAt: 3,
      attempt: 'run',
    },
  ]
  p.issues = [
    {
      id: 'issue',
      kind: 'question',
      peerQuestion: true,
      message: 'question',
      title: 'Which endpoint?',
      task: 'task',
      worker: 'asker',
      at: 4,
      answerVersion: version.repeat(64),
    },
  ]
  return p
}

test('Overview keeps a same-name project identifiable through peer review and the saved receipt', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const app = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 640 } })
  page.setDefaultTimeout(4000)
  const east = project('checkout-east0001', 'a'),
    west = project('checkout-west0002', 'b')
  const state = { projects: [west, east], online: true, signedIn: true }
  const errors = [],
    posts = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/action') {
      posts.push(req.postDataJSON())
      return route.fulfill({ json: { result: 'reply' } })
    }
    if (path === '/api/state') return route.fulfill({ json: state })
    errors.push(path)
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, state)
  await page.addStyleTag({ content: app('.css') })
  await page.addScriptTag({ content: app('.js') })
  const publish = () => page.evaluate((s) => window.publish(s), state)
  const needs = page.getByRole('region', { name: 'Needs you' })
  const row = (tag) => needs.getByRole('button', { name: new RegExp('API · ' + tag + '.*Which endpoint') })
  const dialog = page.getByRole('dialog')
  const submit = dialog.getByRole('button', { name: 'Reply only', exact: true })
  const fits = (el) => el.scrollWidth <= el.clientWidth + 1
  await row('west0002').waitFor()
  assert.doesNotMatch(await needs.innerText(), /private/)
  assert.ok(await needs.evaluate(fits))
  await row('east0001').press('Enter')
  await submit.waitFor()
  assert.match(await dialog.innerText(), /API\s+· east0001/)
  assert.ok(await dialog.evaluate(fits))
  await dialog.getByRole('textbox').fill('Use the east endpoint.')
  state.projects.reverse()
  for (const p of state.projects) p.workers.reverse()
  // Roster updates must not remount the editor or obscure the tag under a long name.
  for (const p of state.projects) p.name = 'Shared'.repeat(13)
  await publish()
  await dialog.getByText('Shared'.repeat(13), { exact: true }).waitFor()
  await submit.focus()
  const tag = dialog.getByText('· east0001', { exact: true })
  assert.ok(
    await tag.evaluate((el) => {
      const r = el.getBoundingClientRect()
      return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight
    }),
  )
  assert.ok(await dialog.evaluate(fits))
  for (const p of state.projects) p.name = 'API'
  await publish()
  await dialog.getByText('API', { exact: true }).waitFor()
  assert.equal(posts.length, 0)
  assert.match(await dialog.innerText(), /API\s+· east0001/)
  await submit.press('Enter')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(posts.length, 1)
  const [{ type, project: target, id, result, expectedAnswerVersion }] = posts
  assert.deepEqual(
    [type, target, id, result, expectedAnswerVersion],
    ['ack', east.id, 'question', 'Use the east endpoint.', 'a'.repeat(64)],
  )

  const follow = page.getByRole('region', { name: 'Last peer reply' })
  // The successful POST identifies the reply. Wait for matching durable evidence.
  assert.equal(await follow.count(), 0)
  const [issue] = east.issues
  issue.closed = result
  issue.peerReply = { id: 'reply', decision: null }
  delete issue.answerVersion
  Object.assign(east.messages[0], { state: 'acted', actedByUser: true, result, actedAt: 6 })
  east.messages.unshift({
    id: 'reply',
    kind: 'message',
    replyTo: 'question',
    from: 'expert',
    to: 'asker',
    text: result,
    resume: 'task',
    at: 6,
    state: 'sent',
    createdByUser: true,
  })
  await publish()
  await row('east0001').waitFor({ state: 'detached' })
  await row('west0002').waitFor()
  await follow.getByText('· east0001').waitFor()
  assert.ok(await follow.evaluate(fits))
  assert.match(await follow.innerText(), /Reply · Sent/)
  const [reply] = east.messages
  for (const override of [
    { messages: [...east.messages, { ...reply }] },
    { issues: [{ ...issue, peerReply: { id: 'other', decision: null } }] },
    { issues: [{ ...issue, peerReply: { id: 'reply', decision: 'shared' } }] },
    { cwd: '/different' },
    { storageHold: { id: 'hold', since: Date.now() } },
    { activityStale: true },
  ]) {
    await page.evaluate((s) => window.publish(s), { ...state, projects: [{ ...east, ...override }, west] })
    await follow.waitFor({ state: 'detached' })
    await publish()
    await follow.waitFor()
  }
  await follow.getByRole('button', { name: 'Dismiss reply shortcut' }).press('Enter')
  await follow.waitFor({ state: 'detached' })
  await publish()
  assert.equal(await follow.count(), 0)
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox', { name: 'Search workspace' }).fill('east endpoint')
  await page.getByRole('option').filter({ hasText: 'Resolved' }).click()
  await dialog.getByRole('button', { name: 'View reply' }).waitFor()
  assert.match(await dialog.innerText(), /API\s+· east0001/)
  assert.doesNotMatch(await dialog.innerText(), /west0002|private/)
  assert.ok(await dialog.evaluate(fits))
  assert.equal(posts.length, 1)
  assert.deepEqual(errors, [])
})
