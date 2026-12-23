import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { page, button, assignment, form, actions, errors } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const prefs = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs') || '{}'))
  const open = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
    await input.waitFor()
  }
  const input = page.getByRole('textbox', { name: 'Describe your workspace' })
  const apply = button('Apply', page.locator('.workspace-prompt'))
  const close = () => button('Close settings').click()
  await assignment.waitFor()
  return { ...app, open, prefs, input, apply, close }
}

test('describe an interface, review changes and undo without clobbering unrelated edits', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, assignment, form, open, close, prefs, input, apply } = app
  await page.evaluate(() => document.fonts.ready)
  await page.locator('nav .nav-more').click()
  await page.locator('nav').getByText('Missions').waitFor()
  await assignment.fill('Test a change')
  await open()
  const before = await prefs()
  await input.fill(
    'Dark mode, compact spacing, use a teal accent, hide Activity and Missions, larger chat text, move the composer to the center',
  )
  await page.getByRole('list', { name: 'Layout preview' }).waitFor()
  assert.deepEqual(await prefs(), before)
  await apply.click()
  const next = await prefs()
  assert.equal(next.theme, 'dark')
  assert.equal(next.density, 'compact')
  assert.equal(next.color, 'Teal')
  assert.equal(next.feed, false)
  assert.deepEqual(next.hiddenNav, ['missions'])
  assert.equal(next.chatTextSize, 'larger')
  assert.equal(next.composerPosition, 'center')
  await close()
  await form.locator('textarea').first().waitFor()
  assert.equal(await assignment.inputValue(), 'Test a change')
  assert.equal(await page.locator('nav').getByText('Missions').count(), 0)
  assert.equal(await page.locator('.feed').count(), 0)
  await open()
  await button('Simple').click()
  await button('Undo layout change').click()
  assert.equal((await prefs()).uiMode, 'simple')
  assert.equal((await prefs()).theme, 'light')
  assert.equal((await prefs()).composerPosition, 'bottom')
  assert.deepEqual((await prefs()).hiddenNav, [])
  await close()
  assert.equal(await assignment.inputValue(), 'Test a change')
})

test('unsupported requests stay local, and manual controls and prompt changes persist on mobile', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, open, close, input, apply, form, button, prefs, reload } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.feed').waitFor({ state: 'hidden' })
  await open()
  await input.fill('Run npm install, create a new agent')
  assert.equal(await apply.count(), 0)
  assert.ok(await button('Generate with Codex').isEnabled())
  await input.fill(
    'Use the threads sidebar, sidebar 282px, no animations, accent #007799, open in map, add a weather widget',
  )
  await page.getByText(/Excluded from local changes.*weather/).waitFor()
  await apply.click()
  const settings = await prefs()
  assert.equal(settings.sidebarWidth, 282)
  assert.equal(settings.threadSidebar, true)
  assert.equal(settings.customAccent, '#007799')
  assert.equal(settings.motion, false)
  assert.equal(settings.start, 'map')
  assert.equal(await input.inputValue(), 'add a weather widget')
  await page.locator('.workspace-controls summary').click()
  await page.getByRole('switch', { name: 'Expand composer actions' }).check()
  await page.getByRole('checkbox', { name: 'Messages', exact: true }).uncheck()
  await close()
  await reload()
  await button('Team templates', form).waitFor()
  assert.deepEqual((await prefs()).hiddenNav, ['messages'])
  assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth))
})

test('Quick search previews a layout request and the right sidebar resizes from its inner edge', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, input, assignment, close, prefs, apply } = app
  await assignment.fill('Unsent task')
  await page.keyboard.press('ControlOrMeta+k')
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  const description = 'Move the sidebar to the right, 280px sidebar, use full width chat, hide Messages'
  await search.fill('/ui ' + description)
  await search.press('Enter')
  await input.waitFor()
  assert.equal(await input.inputValue(), description)
  assert.notEqual((await prefs()).sidebarSide, 'right')
  await apply.click()
  await close()
  await assignment.waitFor()
  assert.equal(await assignment.inputValue(), 'Unsent task')
  assert.equal((await prefs()).mainChat, true)
  const side = page.locator('aside.sidebar')
  const box = await side.boundingBox()
  assert.equal(box.width, 280)
  assert.equal(box.x + box.width, page.viewportSize().width)
  const resize = page.getByRole('separator', { name: 'Resize sidebar' })
  await resize.press('ArrowLeft')
  assert.equal((await prefs()).sidebarWidth, 290)
  assert.equal(await side.getByRole('button', { name: 'Messages', exact: true }).count(), 0)
})

test('save and restore a customized interface as a named layout', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, input, open, apply, button, prefs } = app
  await open()
  await input.fill('Make it look like a terminal, show only Inbox and Tasks, put the prompt at the top')
  await apply.click()
  assert.deepEqual((await prefs()).hiddenNav, ['overview', 'messages', 'activity', 'missions'])
  const name = page.getByRole('textbox', { name: 'Layout name' })
  await name.fill('Terminal desk')
  await name.press('Enter')
  const restore = button('Restore layout Terminal desk')
  await restore.waitFor()
  await input.fill('System font, rounded corners, show Messages, bottom composer')
  await apply.click()
  assert.equal((await prefs()).corners, 'round')
  await restore.click()
  await page.locator('html[data-interface-font="mono"][data-corners="square"]').waitFor()
  assert.equal((await prefs()).composerPosition, 'top')
  assert.deepEqual((await prefs()).hiddenNav, ['overview', 'messages', 'activity', 'missions'])
})
