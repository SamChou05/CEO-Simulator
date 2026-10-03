import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { presentScheduleVersions } from '../server/missions/schedule-review.mjs'
import { makeProject } from '../server/store.mjs'
import { presentProject } from '../server/workspace-tools.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const order = [
  { id: 'work', name: 'Work' },
  { id: 'default', name: 'Default' },
]
const catalog = {
  online: true,
  signedIn: true,
  models: [{ id: 'Atlas', efforts: ['medium'] }],
  defaultModel: 'Atlas',
}

// Identical local reply, task and worker IDs in two projects. The second project is
// not the active one when its account wait is opened from Overview.
function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.model = 'Atlas'
  p.effort = 'medium'
  p.accountRecommendations = { revision: 1, order }
  p.workers = order.map(({ id: accountId }, skin) => ({
    id: skin ? 'editor' : 'author',
    name: 'Sky',
    role: 'Engineer',
    skin,
    accountId,
    chat: [],
  }))
  const task = {
    id: 'guide',
    title: 'Publish ' + name + ' guide',
    worker: 'author',
    status: 'queued',
    at: 1,
    files: 'docs/guide.md',
    deps: [],
  }
  const question = {
    id: 'question',
    kind: 'question',
    from: 'author',
    to: 'editor',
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
    from: 'editor',
    to: 'author',
    text: question.result,
    state: 'sent',
    at: 4,
    replyTo: question.id,
    resume: task.id,
  }
  p.tasks = [task]
  p.messages = [reply, question]
  return p
}

test('Overview keeps offline peer answers attached to the right assignment across reconnects', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for Overview checks')
  }
  t.after(() => browser.close())
  const other = project('Library')
  const p = project('Garden')
  const connections = {
    ...catalog,
    accounts: order.map((a) => ({ ...catalog, ...a, online: a.id === 'default' })),
  }
  const snapshot = () => ({
    ...connections,
    projects: [other, p].map((project) =>
      presentScheduleVersions(presentProject(project, connections), connections),
    ),
  })
  const output = await workspaceBundle({ production: true, fonts: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 320, height: 700 } })
  page.setDefaultTimeout(4000)
  const calls = [],
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: snapshot() })
    if (request.method() !== 'GET') calls.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:prefs', JSON.stringify({ start: 'overview' }))
    localStorage.setItem('relay:project', initial.projects[0].id)
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (s) => fn({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const publish = () => page.evaluate((s) => window.publish(s), snapshot())
  const waits = page.getByRole('region', { name: 'Work to check' })
  const row = waits.locator('.ov-signal').filter({ hasText: 'Garden' })
  const primary = row.getByRole('button', { name: /Account offline.*Publish Garden/ })
  const settings = row.getByRole('button', { name: 'Connection settings', exact: true })
  const link = row.getByRole('button', { name: /^Open reply/ })
  const dialog = page.getByRole('dialog')
  const close = async () => {
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  await primary.waitFor()
  assert.equal(await waits.locator('.ov-signal').count(), 2)
  assert.equal(await page.getByRole('region', { name: 'Needs you' }).count(), 0)
  assert.equal(await waits.getByRole('button', { name: /Compare agents/ }).count(), 0)
  assert.equal(await settings.count(), 1)
  assert.equal(await link.count(), 1, await row.innerText())
  assert.equal(await link.innerText(), 'Open reply')
  assert.match(await primary.innerText(), /Reply from Sky \(editor\)/)
  assert.equal(
    await row.getByRole('button', { name: /^Open reply.*Sky \(editor\)/ }).count(),
    1,
    await link.ariaSnapshot(),
  )
  assert.ok(
    await row.evaluate((el) =>
      [el, ...el.querySelectorAll('button')].every((node) => {
        const rect = node.getBoundingClientRect()
        return rect.left >= 0 && rect.right <= innerWidth + 1 && node.scrollWidth <= node.clientWidth + 1
      }),
    ),
  )

  // Replace just the answer ID, while keeping the sender and visible title identical.
  await link.focus()
  await page.keyboard.down('Space')
  p.messages[0].id = 'replacement'
  await publish()
  await row.getByRole('button', { name: /^Open reply.*replacement$/ }).waitFor()
  await page.keyboard.up('Space')
  assert.equal(await dialog.count(), 0)
  await link.focus()
  await page.keyboard.down('Space')
  connections.accounts[0].online = true
  await publish()
  await link.waitFor({ state: 'detached' })
  await page.keyboard.up('Space')
  assert.equal(await dialog.count(), 0)

  // Restore the project-local ID collision for deliberate navigation.
  connections.accounts[0].online = false
  p.messages[0].id = 'answer'
  await publish()
  await row.getByRole('button', { name: /^Open reply.*answer$/ }).press('Enter')
  await dialog.getByText('Ship Garden', { exact: true }).waitFor()
  await dialog.getByText('Release Garden today?', { exact: true }).waitFor()
  await dialog.getByRole('button', { name: 'View original question' }).waitFor()
  await close()
  await primary.press('Enter')
  await dialog.getByText(p.tasks[0].title, { exact: true }).waitFor()
  await close()
  await settings.press('Enter')
  await dialog.getByRole('heading', { name: 'Connection', exact: true }).waitFor()
  await close()
  // Inspecting an answer mid-edit must not discard an unsent assignment draft.
  await primary.press('Enter')
  await dialog.getByRole('button', { name: 'Edit', exact: true }).press('Enter')
  const goal = dialog.locator('[name="title"]')
  const recipient = dialog.getByRole('combobox', { name: /^Assign to/ })
  await goal.fill('Edited goal')
  await recipient.selectOption('editor')
  await dialog.locator('summary').filter({ hasText: 'Review pending replies' }).press('Enter')
  for (const method of ['Close', 'backdrop']) {
    await dialog.getByRole('button', { name: /^Open reply from/ }).press('Enter')
    await dialog.getByText('Ship Garden', { exact: true }).waitFor()
    if (method === 'Close') {
      const dismiss = dialog.getByRole('button', { name: 'Close', exact: true })
      await dialog.getByRole('button', { name: 'View original question' }).press('Enter')
      await dialog.getByText('Release Garden today?', { exact: true }).waitFor()
      await dismiss.press('Enter')
      await dialog.getByRole('button', { name: 'View original question' }).waitFor()
      await dismiss.press('Enter')
    } else await page.locator('.shade.panel-message').dispatchEvent('mousedown')
    assert.equal(await goal.inputValue(), 'Edited goal')
    assert.equal(await recipient.inputValue(), 'editor')
    assert.equal(await dialog.getByRole('checkbox', { name: /^Dismiss pending replies/ }).isChecked(), false)
  }
  assert.deepEqual(calls, [])
  assert.deepEqual(errors, [])
})
