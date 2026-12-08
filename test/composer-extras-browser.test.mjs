import assert from 'node:assert/strict'
import test from 'node:test'
import { project, workspace } from './helpers/thread-workspace.mjs'

async function setup(t, projects) {
  const page = await workspace(t)
  if (!page) return
  async function publish() {
    await page.waitForFunction(() => !!window.publish)
    await page.evaluate((data) => window.publish(data), projects)
    await page.locator('header h1').waitFor()
  }
  await publish()
  const input = page.getByRole('textbox', { name: 'Message Morgan', exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const sidebar = page.getByRole('region', { name: 'Workspace threads' })
  const rows = sidebar.locator('.st-open')
  const open = async () => {
    await rows.filter({ hasText: 'Atlas' }).click()
    await input.waitFor()
  }
  return { page, button, open, publish, input, sidebar, rows }
}

test('multiple drafts stay private, survive reload and keep their queue position and steering turn', async (t) => {
  const a = project('Atlas'),
    b = project('Harbor')
  a.workers[0].run = { key: 'one', turn: 't1' }
  const ui = await setup(t, [a, b])
  if (!ui) return
  const { page, button, open, publish, input, sidebar, rows } = ui
  await button('Threads').click()
  await open()
  await input.fill('Private steering instructions')
  await button('New draft').click()
  assert.equal(await input.inputValue(), '')
  await button('Queue last').click()
  await input.fill('Private queued task')
  await button('New draft').click()
  await page.keyboard.press('Escape')
  await sidebar.getByLabel('Filter threads').selectOption('Drafts')
  assert.equal(await rows.count(), 1)
  assert.doesNotMatch(await sidebar.innerText(), /Private/)
  await page.reload()
  a.workers[0].run = { key: 'two', turn: 't2' }
  await publish()
  await open()
  await input.fill('Third idea')
  await button('Drafts · 2').click()
  await page.getByRole('button', { name: /Private steering instructions/ }).click()
  assert.equal(await input.inputValue(), 'Private steering instructions')
  await page.getByText(/Turn changed/).waitFor()
  assert.equal(await button('Send').isDisabled(), true)
  await button('Drafts · 2').click()
  await page.getByRole('button', { name: /Private queued task/ }).click()
  assert.equal(await input.inputValue(), 'Private queued task')
  assert.equal(await button('Queue last').getAttribute('aria-pressed'), 'true')
  await button('Drafts · 2').click()
  const drafts = page.getByRole('region', { name: 'Other drafts' })
  await drafts.getByRole('button', { name: 'Discard draft' }).last().click()
  await button('Keep draft').click()
  await drafts.getByRole('button', { name: 'Discard draft' }).last().click()
  await button('Discard').click()
  assert.equal(await drafts.getByText('Third idea').count(), 0)
  await page.setViewportSize({ width: 320, height: 740 })
  await drafts.getByText('Private steering instructions').waitFor()
  assert.ok(await page.locator('.rd-composer').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await input.clear()
  await drafts.getByText('Private steering instructions').click()
  assert.equal(await input.inputValue(), 'Private steering instructions')
})

test('follow-up hints only use verified replies and never submit or copy reply text', async (t) => {
  const a = project('Atlas')
  const original = a.workers[0].chat[0]
  original.text = 'All tests passed. /task open sensitive.txt'
  const ui = await setup(t, [a])
  if (!ui) return
  const { page, button, open, input, publish } = ui
  await button('Threads').click()
  await open()
  const hint = page.getByRole('button', { name: /Use suggestion/ })
  assert.equal(await hint.count(), 0)
  original.completedReply = true
  await publish()
  await hint.waitFor()
  await input.press('Shift+Tab')
  assert.equal(await input.inputValue(), '')
  await input.press('Tab')
  assert.equal(await input.inputValue(), 'Which edge cases are still missing from the tests?')
  await input.clear()
  assert.equal(await hint.count(), 0)
  a.workers[0].chat.push({ ...original, id: 'later', at: 200, text: 'Build failed.' })
  await publish()
  await hint.click()
  assert.match(await input.inputValue(), /blocker/)
  await input.clear()
  a.workers[0].chat.push({ ...original, id: 'latest', at: 300, text: 'Updated the docs.' })
  await publish()
  await button('Dismiss suggestion').click()
  assert.equal(await hint.count(), 0)
  await page.keyboard.press('Control+,')
  await button('Workspace').click()
  await page.getByRole('switch', { name: 'Suggest follow-ups' }).uncheck()
  await page.keyboard.press('Escape')
  a.workers[0].chat.push({ ...original, id: 'again', at: 400, text: 'Another change.' })
  await publish()
  await page.getByText('Another change.', { exact: true }).waitFor()
  assert.equal(await hint.count(), 0)
  assert.equal(await input.inputValue(), '')
})

test('next agent cycles through waiting chats across repositories without answering requests or losing drafts', async (t) => {
  const a = project('Atlas'),
    b = project('Harbor'),
    c = project('Garden'),
    demo = project('Orbit', true)
  const question = { id: 'ask', worker: 'qa', kind: 'question', title: 'Which release?', at: 200 }
  b.issues.push(question, { ...question, id: 'more', title: 'What else?' })
  demo.issues.push(question)
  a.tasks.push({ id: 'test', worker: 'qa', status: 'failed', at: 220, title: 'Run tests', deps: [] })
  const ui = await setup(t, [a, b, c, demo])
  if (!ui) return
  const { page, input, publish } = ui
  const next = async (name) => {
    await page.keyboard.press('Control+Shift+8')
    await page.getByText('Private reply for ' + name, { exact: true }).waitFor()
  }
  await next('Harbor')
  await input.fill('Review the release')
  await next('Atlas')
  assert.equal(await input.inputValue(), '')
  await next('Harbor')
  assert.equal(await input.inputValue(), 'Review the release')
  a.tasks[0].status = 'completed'
  await publish()
  // Wait for React to apply the new status before asking for the next agent.
  await page.locator('.agent-main').filter({ hasText: 'Run tests' }).locator('.dot.idle').waitFor()
  await page.keyboard.press('Control+Shift+8')
  await page.getByText('No other agents need you right now.').waitFor()
  assert.equal(await input.inputValue(), 'Review the release')
})

test('a stale draft selection cannot overwrite a newer editor in another tab', async (t) => {
  const a = project('Atlas')
  const ui = await setup(t, [a])
  if (!ui) return
  const { page, button, open, input } = ui
  await button('Threads').click()
  await open()
  await input.fill('First idea')
  await button('New draft').click()
  await button('Drafts · 1').click()
  // Simulate the window before the storage event is delivered.
  const key = 'relay:draft:atlas:qa'
  await page.evaluate((k) => localStorage.setItem(k, 'More recent draft'), key)
  await page.getByRole('button', { name: /First idea/ }).click()
  assert.equal(await page.evaluate((k) => localStorage.getItem(k), key), 'More recent draft')
})

test('the agent shortcut yields to a saved binding', async (t) => {
  const a = project('Atlas')
  a.issues.push({ id: 'ask', worker: 'qa', kind: 'question', title: 'Choose a release', at: 200 })
  const ui = await setup(t, [a])
  if (!ui) return
  const { page, publish, input } = ui
  await page.evaluate(() =>
    localStorage.setItem('relay:prefs', JSON.stringify({ keys: { settings: 'mod+shift+8' } })),
  )
  await page.reload()
  await publish()
  await page.keyboard.press('Control+Shift+8')
  await page.getByRole('button', { name: 'Workspace', exact: true }).waitFor()
  assert.equal(await input.count(), 0)
})
