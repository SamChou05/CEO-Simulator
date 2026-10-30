import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture() {
  const p = makeProject('Studio', '/fixture/studio', 'main')
  p.workers = ['asker', 'expert'].map((id, skin) => ({ id, skin, name: 'Sam', role: 'Editor', chat: [] }))
  p.missions = []
  const title = 'Which endpoint?'
  const now = Date.now() - 1000
  for (const [run, goal, offset] of [
    ['b', 'Mobile release', 20],
    ['a', 'Web release', 10],
  ]) {
    const at = now + offset
    const task = 'contract-' + run.repeat(8)
    p.tasks.push({
      id: task,
      title: 'Verify contract',
      at,
      worker: 'asker',
      deps: [],
      status: 'waiting',
      assignmentVersion: run.repeat(32),
    })
    p.missions.push({ id: run, goal, at, steps: [{ id: 'same-stage', task }] })
    p.messages.push({
      id: 'q-' + run,
      kind: 'question',
      text: title,
      from: 'asker',
      to: 'expert',
      task,
      at: at + 1,
      state: 'received',
      receivedAt: at + 2,
      attempt: 'attempt-' + run,
    })
    p.issues.push({
      id: 'issue-' + run,
      title,
      kind: 'question',
      peerQuestion: true,
      message: 'q-' + run,
      task,
      worker: 'asker',
      at: at + 3,
      answerVersion: run.repeat(64),
    })
  }
  return { projects: [p], online: true, signedIn: true }
}

test('Needs you distinguishes identical questions by the exact mission and assignment at 390px', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const app = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 390, height: 844 } })
  page.setDefaultTimeout(4000)
  const state = fixture()
  const [p] = state.projects
  const posts = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/')
      return r.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/relay.svg') return r.fulfill({ status: 204 })
    if (path === '/api/state') return r.fulfill({ json: state })
    if (path === '/api/action') {
      posts.push(r.request().postDataJSON())
      return r.fulfill({ json: { result: true } })
    }
    errors.push(path)
    return r.abort()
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
  const needs = page.getByRole('region', { name: 'Needs you' })
  const rows = needs.getByRole('button', { name: /Which endpoint/ })
  await rows.nth(1).waitFor()
  await page.evaluate(() => document.fonts.ready)
  assert.equal(await rows.count(), 2)
  const mobile = rows.filter({ hasText: 'Mission · Mobile release' })
  const web = rows.filter({ hasText: 'Mission · Web release' })
  assert.match(await mobile.innerText(), /#bbbbbbbb.*Verify contract/)
  assert.match(await web.innerText(), /#aaaaaaaa.*Verify contract/)
  assert.ok(
    await needs.evaluate(
      (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
    ),
  )
  const publish = (overrides) =>
    page.evaluate((s) => window.publish(s), { ...state, projects: [{ ...p, ...overrides }] })
  const [newer, older] = p.missions
  // Same goal, task title and step ID. Match the numbered run even after a refresh.
  const repeated = [newer, { ...older, goal: newer.goal }]
  await publish({ missions: repeated })
  const first = needs.getByRole('button', { name: /Which endpoint.*Mission · Run 1 · Mobile release/ })
  assert.match(await first.innerText(), /#aaaaaaaa/)
  assert.match(await rows.filter({ hasText: 'Run 2' }).innerText(), /#bbbbbbbb/)
  await first.focus()
  await publish({
    missions: repeated,
    workers: [...p.workers].reverse(),
    tasks: [...p.tasks].reverse(),
  })
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('textbox').fill('Use /v1')
  assert.equal(posts.length, 0)
  await dialog.getByRole('button', { name: 'Reply only', exact: true }).press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(posts.length, 1)
  const [{ type, project, id, expectedAnswerVersion }] = posts
  assert.deepEqual([type, project, id, expectedAnswerVersion], ['ack', p.id, 'q-a', 'a'.repeat(64)])

  // A delegate can inherit the mission, but conflicting claims cannot establish one.
  const [b, a] = p.tasks
  await publish({
    tasks: [b, { ...a, parent: 'lead', title: 'Check schema' }, { ...a, id: 'lead', title: 'Review docs' }],
    missions: [newer, { ...older, steps: [{ id: 'plan', task: 'lead' }] }],
  })
  await web.getByText('Task · Check schema', { exact: true }).waitFor()
  await publish({ missions: [newer, { ...older, id: newer.id }] })
  await needs
    .getByText(/Mission ·/)
    .first()
    .waitFor({ state: 'detached' })
  assert.equal(await rows.filter({ hasText: 'Verify contract' }).count(), 2)
  await publish({ missions: [newer, { ...older, steps: [...older.steps, ...newer.steps] }] })
  await web.waitFor()
  assert.equal(await mobile.count(), 0)
  await publish({ tasks: [...p.tasks, p.tasks[1]] })
  await mobile.waitFor()
  assert.equal(await web.count(), 0)
  assert.equal(await rows.filter({ hasText: 'Exchange details unavailable' }).count(), 1)
  await publish({ missions: repeated })
  await first.waitFor()
  await page.getByTitle('Show sidebar', { exact: true }).press('Enter')
  await page
    .locator('nav')
    .getByRole('button', { name: /^Inbox/ })
    .press('Enter')
  const inbox = page.locator('.decision-row')
  await inbox.filter({ hasText: 'Run 1 · Mobile release' }).filter({ hasText: '#aaaaaaaa' }).waitFor()
  await inbox.filter({ hasText: 'Run 2 · Mobile release' }).filter({ hasText: '#bbbbbbbb' }).press('Enter')
  const team = dialog.getByRole('group', { name: 'Peer question' })
  await team.getByText('Run 2 · Mobile release').waitFor()
  assert.match(await team.innerText(), /Task #bbbbbbbb/)
  assert.equal(posts.length, 1)
  assert.deepEqual(errors, [])
})
