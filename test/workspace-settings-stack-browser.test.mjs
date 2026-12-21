// Exercise the real app with an isolated snapshot. No provider or live filesystem.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t, seed) {
  const app = await chatProject(t, seed)
  if (!app) return
  const { page, button, actions, errors } = app
  // The keyboard handler ignores shortcuts before the initial snapshot mounts.
  await page.locator('.team-map').waitFor()
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  const press = (key) => page.keyboard.press('ControlOrMeta+' + key)
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  const label = page.getByLabel('Display name')
  const name = page.getByLabel('Layout name', { exact: true })
  const search = page.getByRole('combobox', { name: 'Search workspace' })
  const quick = async (title) => {
    await press('k')
    await search.fill(title)
    await page
      .getByRole('option', { name: new RegExp(title) })
      .first()
      .click()
    await search.waitFor({ state: 'hidden' })
  }
  async function save() {
    await press(',')
    await button('Workspace').click()
    await name.fill('Garden board')
    await name.press('Enter')
    await button('Restore layout Garden board').waitFor()
    await button('Close settings').click()
  }
  return { ...app, press, settings, search, quick, label, name, save }
}

async function check(field, original, text) {
  await field.waitFor()
  assert.ok(await field.evaluate((el, old) => old === el && el === document.activeElement, original))
  assert.equal(await field.inputValue(), text)
}

test('chat and brief move and resize from either inner edge without replacing a draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, press, quick, save } = app
  const side = page.getByRole('combobox', { name: 'Chat and brief side' })
  const divider = page.getByRole('separator', { name: 'Resize chat', exact: true })
  const drawer = page.locator('.drawer.docked')
  async function move(from, to) {
    await press(',')
    await button('Workspace').click()
    assert.equal(await side.inputValue(), from)
    await side.selectOption(to)
    await button('Close settings').click()
  }
  async function verify(left, width) {
    await divider.and(page.locator('[aria-valuenow="' + width + '"]')).waitFor()
    const box = await drawer.boundingBox()
    const edge = await divider.boundingBox()
    const main = await page.locator('main').boundingBox()
    assert.equal(box.width, width)
    assert.equal(left ? box.x + width : box.x, left ? main.x : main.x + main.width)
    assert.ok(Math.abs(left ? edge.x + edge.width - main.x : edge.x - box.x) < 2)
  }
  async function drag(dx) {
    const { x, y, width, height } = await divider.boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + dx, y + height / 2, { steps: 4 })
    await page.mouse.up()
  }
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const draft = 'Keep this unsent message.'
  await input.fill(draft)
  const original = await input.elementHandle()
  await verify(false, 430)
  await drag(-30)
  await verify(false, 460)
  await divider.press('ArrowRight')
  await verify(false, 450)
  await input.focus()
  await move('right', 'left')
  await check(input, original, draft)
  await verify(true, 450)
  assert.equal((await drawer.boundingBox()).x, (await page.locator('.sidebar').boundingBox()).width)
  await drag(50)
  await verify(true, 500)
  await divider.press('ArrowLeft')
  await verify(true, 490)
  await press('b')
  await input.focus()
  await save()
  await move('left', 'right')
  await verify(false, 490)
  await quick('Garden board')
  await verify(true, 490)
  assert.equal((await drawer.boundingBox()).x, 0)
  await check(input, original, draft)
  await page.setViewportSize({ width: 390, height: 750 })
  await page.locator('.drawer [aria-modal=true]').waitFor()
  assert.equal(await divider.count(), 0)
  await page.setViewportSize({ width: 1320, height: 820 })
  await verify(true, 490)
  await check(input, original, draft)
  await page.keyboard.press('Escape')
  await press('Shift+b')
  await page.getByTitle('Add finding').click()
  const note = page.getByPlaceholder('Keep a concise, reusable finding…')
  await note.fill('Unpublished')
  const finding = await note.elementHandle()
  await verify(true, 490)
  await move('left', 'right')
  await verify(false, 490)
  await check(note, finding, 'Unpublished')
})

test('Settings shortcuts return to the docked composer without replacing its selection or settings drafts', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, settings, search, press, quick, label, name, save } = app
  await save()
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const draft = 'Check the keyboard shortcuts.\n'.repeat(175)
  await input.fill(draft)
  const original = await input.elementHandle()
  await button('Expand composer').click()
  await input.evaluate((el) => el.setSelectionRange(94, 167, 'backward'))
  await press('k')
  await search.waitFor()
  await press('k')
  await check(input, original, draft)
  await quick('Garden board')
  await check(input, original, draft)
  await press(',')
  await label.fill('Temporary project label')
  await press(',')
  await settings.waitFor()
  await quick('Workspace preferences')
  await name.fill('Not saved yet')
  const editor = await name.elementHandle()
  await quick('Open settings')
  await check(name, editor, 'Not saved yet')
  await quick('Workspace preferences')
  await check(name, editor, 'Not saved yet')
  assert.equal(await page.locator('.panel-settings').count(), 1)
  await button('Use Code review').click()
  assert.equal(await name.inputValue(), 'Not saved yet')
  await button('Project').click()
  assert.equal(await label.inputValue(), 'Temporary project label')
  await quick('Workspace preferences')
  assert.equal(await name.inputValue(), 'Not saved yet')
  assert.ok(await name.evaluate((el, old) => el === old, editor))
  await button('Close settings').click()
  await check(input, original, draft)
  await quick('Workspace preferences')
  await button('Undo Code review').click()
  await check(input, original, draft)
  await press(',')
  await button('Workspace').click()
  await name.fill('Keep this layout title')
  await button('Restore layout Garden board').click()
  assert.equal(await name.inputValue(), 'Keep this layout title')
  await page.locator('.panel-settings').click({ position: { x: 2, y: 2 } })
  await check(input, original, draft)
  assert.deepEqual(
    await input.evaluate((el) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
    [94, 167, 'backward'],
  )
  assert.ok(await button('Restore composer').isVisible())
})

test('starter, named layout and Escape return to an unfinished rule above split chats', async (t) => {
  const app = await setup(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'link',
      kind: 'message',
      text: 'Build ready',
      from: ari.id,
      to: scout.id,
      at: 3,
      state: 'received',
    })
  })
  if (!app) return
  const { page, button, quick, save, press, settings } = app
  await save()
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const left = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const right = page.getByRole('textbox', { name: 'Message Scout Park', exact: true })
  await left.fill('My unsent assignment.')
  await right.fill('/connect Ari')
  await right.press('Enter')
  const note = page.getByRole('textbox', { name: /Note to recipient/ })
  const draft = 'Report any accessibility gaps before completing the task.'
  await note.fill(draft)
  const original = await note.elementHandle()
  await quick('Workspace preferences')
  await button('Use Code review').click()
  await check(note, original, draft)
  await press(',')
  await settings.waitFor()
  await page.keyboard.press('Escape')
  await check(note, original, draft)
  await quick('Workspace preferences')
  await button('Restore layout Garden board').click()
  await check(note, original, draft)
  await button('Cancel').click()
  assert.equal(await left.inputValue(), 'My unsent assignment.')
  assert.equal(await right.inputValue(), '/connect Ari')
})

test('a task built from a pinned excerpt survives a layout change with its original title and evidence', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, quick } = app
  const path = 'index.ts'
  const source = 'export const part = 3\nexport const tax = 2\n'
  await page.route('**/api/action', (route) => {
    const request = route.request().postDataJSON()
    const reply = (result) => route.fulfill({ json: { result } })
    if (request.type === 'listFiles')
      return reply({
        checkoutId: 'c'.repeat(43),
        branch: 'main',
        files: [{ path }],
        total: 1,
        truncated: false,
      })
    if (request.type === 'readFile' && request.path === path)
      return reply({ path, text: source, size: source.length, binary: false, truncated: false })
    return route.fallback()
  })
  await page.keyboard.press('ControlOrMeta+Shift+e')
  await button(path).click()
  await button('Line 1').click()
  await button('Dock files').click()
  const files = page.getByRole('region', { name: 'Project files', exact: true })
  const filePanel = await files.elementHandle()
  const newTask = files.getByRole('button', { name: 'New task', exact: true })
  await button('Open Ari conversation').click()
  await page.getByRole('textbox', { name: 'Message Ari', exact: true }).fill('My chat draft.')
  await newTask.click()
  const title = page.locator('[name="title"]')
  const evidence = page.locator('[name="evidence"]')
  const draft = 'Review the selected value'
  await title.fill(draft)
  const original = await title.elementHandle()
  const excerpt = await evidence.inputValue()
  assert.match(excerpt, /index\.ts#L1/)
  await quick('Workspace preferences')
  await button('Use Code review').click()
  await check(title, original, draft)
  assert.equal(await evidence.inputValue(), excerpt)
  await button('Back').click()
  assert.ok(await files.evaluate((el, old) => el === old, filePanel))
  assert.ok(await newTask.isVisible())
})

test('a project menu and a nested connection thread preserve the original project and edited settings', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, p, ari, label, press, quick } = app
  const other = { ...p, id: 'second', cwd: '/other', name: 'Other', workers: [{ ...ari, name: 'Ari Two' }] }
  await page.evaluate(
    (projects) => window.publish({ projects, online: false, signedIn: false, models: [] }),
    [p, other],
  )
  await button('Open Ari conversation').click()
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await input.fill('Keep the Garden draft.')
  const original = await input.elementHandle()
  await page.getByTitle('/other', { exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Project settings' }).click()
  assert.equal(await label.getAttribute('placeholder'), 'Other')
  await label.fill('Draft project label')
  await button('Connection').click()
  await page.getByRole('button', { name: /Open thread for Ari Two/ }).click()
  const child = page.getByRole('textbox', { name: 'Message Ari Two', exact: true })
  await child.fill('Second project only')
  await press(',')
  await page.getByText('Use Back to return to Settings.').waitFor()
  await quick('Workspace preferences')
  assert.equal(await page.locator('.panel-settings').count(), 1)
  assert.equal(await child.inputValue(), 'Second project only')
  await button('Close').click()
  await button('Project').click()
  assert.equal(await label.inputValue(), 'Draft project label')
  await button('Close settings').click()
  await check(input, original, 'Keep the Garden draft.')
})

test('desktop sidebar preference survives a mobile layout restore, mobile navigation and real storage events', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, press, quick, save, name } = app
  const resize = async (width) => {
    await page.setViewportSize({ width, height: 760 })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
  }
  const visible = page.getByTitle('Hide sidebar', { exact: true })
  const hidden = page.getByTitle('Show sidebar', { exact: true })
  const overlay = page.getByRole('dialog', { name: 'Workspace navigation' })
  const preference = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:prefs')).sidebar)
  await save()
  await press('b')
  await hidden.waitFor()
  assert.equal(await preference(), false)
  await resize(390)
  await press('b')
  await overlay.waitFor()
  await press('b')
  await overlay.waitFor({ state: 'hidden' })
  await press('b')
  await overlay.getByRole('button', { name: 'Tasks', exact: true }).click()
  await overlay.waitFor({ state: 'hidden' })
  assert.equal(await preference(), false)
  await resize(1320)
  await hidden.waitFor()
  await resize(850)
  await quick('Garden board')
  await page.locator('.team-map').waitFor()
  assert.equal(await preference(), true)
  assert.equal(await overlay.count(), 0)
  await resize(1510)
  await visible.waitFor()
  await press(',')
  await button('Workspace').click()
  await name.fill('Saved after widening')
  await name.press('Enter')
  await button('Restore layout Saved after widening').waitFor()
  assert.equal(
    await page.evaluate(
      () => JSON.parse(localStorage.getItem('relay:workspace-layouts:v1'))[0].prefs.sidebar,
    ),
    true,
  )
  await button('Close settings').click()

  // Use a second page in this isolated origin so real storage events drive
  // the workspace. A background change shouldn't open or close a phone menu.
  const [peer] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => void window.open('about:blank')),
  ])
  await page.bringToFront()
  const change = (sidebar) =>
    peer.evaluate((sidebar) => {
      const prefs = JSON.parse(localStorage.getItem('relay:prefs'))
      localStorage.setItem('relay:prefs', JSON.stringify({ ...prefs, sidebar }))
    }, sidebar)
  await change(false)
  await hidden.waitFor()
  await change(true)
  await visible.waitFor()
  await resize(390)
  await hidden.waitFor()
  await press('b')
  await overlay.waitFor()
  await change(false)
  await page.evaluate(() => new Promise(requestAnimationFrame))
  assert.ok(await overlay.isVisible())
  await page.keyboard.press('Escape')
  await hidden.waitFor()
  await resize(1510)
  await hidden.waitFor()
  await peer.close()
})
