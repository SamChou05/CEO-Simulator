// Offline workspace with two independent pin sets and mocked file lists.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Pinned chats and Files float, snap and recover their own project geometry', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const desktop = { width: 1540, height: 900 }
  const page = await browser.newPage({ offline: true, viewport: desktop, reducedMotion: 'reduce' })
  page.setDefaultTimeout(4000)
  const assets = await workspaceBundle({ production: true, fonts: true })
  const projects = ['Garden', 'Store'].map((id) => {
    const p = makeProject(id, '/fixture/' + id, 'main')
    p.id = id
    p.workers = ['Ari', 'Kai', 'Morgan'].map((name, skin) => ({
      id: name,
      name,
      skin,
      role: 'Engineer',
      chat: [],
    }))
    return p
  })
  const state = { projects, online: true, signedIn: true, models: [] }
  const errors = []
  const lists = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: state })
    if (path === '/api/action') {
      const { type, project } = route.request().postDataJSON()
      if (type !== 'listFiles') errors.push(type)
      lists.push(project)
      return route.fulfill({
        json: {
          result: {
            checkoutId: 'a'.repeat(43),
            branch: 'main',
            files: [{ path: project + '.ts', untracked: false }],
            total: 1,
            truncated: false,
          },
        },
      })
    }
    return route.fulfill({ status: 204 })
  })
  const mount = async () => {
    await page.goto('https://relay.invalid/')
    await page.evaluate((state) => {
      localStorage.setItem('relay:project', 'Garden')
      localStorage.setItem('relay:view', 'map')
      localStorage.setItem(
        'relay:prefs',
        JSON.stringify({
          dock: true,
          sidebar: false,
          projectViews: Object.fromEntries(
            state.projects.map((p) => [p.id, { pins: p.workers.map((w) => w.id) }]),
          ),
        }),
      )
      window.EventSource = class {
        set onmessage(fn) {
          fn({ data: JSON.stringify(state) })
        }
        close() {}
      }
    }, state)
    await page.addStyleTag({ content: assets('.css') })
    await page.addScriptTag({ content: assets('.js') })
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const grip = (name) => page.getByRole('group', { name: 'Move ' + name, exact: true })
  const handle = (name) => page.getByRole('separator', { name: 'Resize ' + name, exact: true })
  const pins = page.locator('.pins-bar')
  const files = page.getByRole('region', { name: 'Project files' })
  const drag = async (target, dx, dy) => {
    const rect = await target.boundingBox()
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx, y + dy, { steps: 5 })
  }
  const open = async (name) => {
    await page.keyboard.press('ControlOrMeta+Shift+e')
    await button(name + '.ts').waitFor()
    await button('Dock files').click()
    await files.waitFor()
  }
  const choose = async (name, expected) => {
    await page.getByTitle('Show sidebar').click()
    await page.locator('.project-name').filter({ hasText: name }).click()
    if (expected) {
      await button('Dock files right').waitFor()
      const sidebar = await page.locator('.sidebar').boundingBox()
      assert.deepEqual(await files.boundingBox(), { ...expected, x: expected.x + sidebar.width })
    }
    await page.getByTitle('Hide sidebar').click()
    await pins.waitFor()
  }
  await mount()
  await button('Open pinned chat with Ari').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Keep this message')
  await button('Float pinned chats').click()
  const start = await pins.boundingBox()
  await drag(grip('pinned chats'), -110, 125)
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await pins.boundingBox(), start)
  assert.equal(await draft.inputValue(), 'Keep this message')
  await drag(grip('pinned chats'), -110, 125)
  await page.mouse.up()
  await handle('pinned chats').press('Shift+ArrowLeft')
  const moved = await pins.boundingBox()
  assert.equal(moved.x, start.x - 110)
  assert.equal(moved.y, start.y + 125)
  assert.equal(moved.width, start.width - 40)
  await drag(grip('pinned chats'), 0, desktop.height - moved.y - 20)
  await page.locator('.dock-preview[data-edge="bottom"]').waitFor()
  await page.mouse.up()
  const bottom = await pins.boundingBox()
  assert.equal(bottom.y + bottom.height, desktop.height)
  await grip('pinned chats').press('Home')
  assert.ok((await pins.boundingBox()).y < 100)
  await grip('pinned chats').press('Enter')
  assert.deepEqual(await pins.boundingBox(), moved)
  await draft.press('Escape')
  await open('Garden')
  await page.evaluate(() => (window.reader = document.querySelector('.files-view')))
  const dock = await files.boundingBox()
  await drag(grip('files'), -240, 165)
  await page.mouse.up()
  await button('Dock files left').waitFor()
  const floated = await files.boundingBox()
  assert.ok(floated.x < dock.x && floated.y > dock.y)
  await drag(handle('files'), -48, -60)
  await page.mouse.up()
  await grip('files').press('Shift+ArrowLeft')
  await handle('files').press('ArrowDown')
  const resized = await files.boundingBox()
  assert.equal(resized.width, floated.width - 48)
  assert.equal(resized.height, floated.height - 50)
  assert.equal(resized.x, floated.x - 40)
  await drag(grip('files'), -resized.x - 170, 0)
  await page.locator('.dock-preview[data-edge="left"]').waitFor()
  await page.mouse.up()
  assert.equal((await files.boundingBox()).x, 0)
  await button('Float files').click()
  assert.deepEqual(await files.boundingBox(), resized)
  assert.ok(await page.evaluate(() => window.reader === document.querySelector('.files-view')))
  await page.setViewportSize({ width: 390, height: 720 })
  await button('Open pinned files').waitFor()
  assert.equal(await button('Float pinned chats').count(), 0)
  assert.equal((await pins.boundingBox()).width, 390)
  await page.setViewportSize(desktop)
  await button('Dock files right').waitFor()
  assert.deepEqual(await files.boundingBox(), resized)
  assert.deepEqual(await pins.boundingBox(), moved)
  await choose('Store')
  await button('Float pinned chats').waitFor()
  assert.equal(await button('Float pinned chats').getAttribute('aria-pressed'), 'false')
  await open('Store')
  assert.deepEqual(await files.boundingBox(), dock)
  await choose('Garden', resized)
  await button('Dock files right').waitFor()
  assert.deepEqual(await files.boundingBox(), resized)
  assert.deepEqual(await pins.boundingBox(), moved)
  await mount()
  await button('Dock pinned chats to bottom').waitFor()
  assert.deepEqual(await pins.boundingBox(), moved)
  assert.equal(await files.count(), 0)
  await open('Garden')
  assert.deepEqual(await files.boundingBox(), resized)

  // A named layout should carry the floating geometry without file contents.
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  await settings()
  await page.getByLabel('Layout name').fill('Reading')
  await button('Save layout').click()
  await button('Restore layout Reading').waitFor()
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:workspace-layouts:v1'))[0])
  assert.equal(saved.files.frame.floating, true)
  assert.equal(saved.files.frame.width, resized.width)
  assert.doesNotMatch(JSON.stringify(saved), /Garden\.ts|Keep this message/)
  await button('Close settings').click()
  await grip('files').press('End')
  assert.deepEqual(await files.boundingBox(), dock)
  await settings()
  await button('Restore layout Reading').click()
  await button('Close settings').waitFor({ state: 'hidden' })
  await button('Dock files right').waitFor()
  assert.deepEqual(await files.boundingBox(), resized)
  assert.deepEqual(lists, ['Garden', 'Store', 'Garden'])
  assert.deepEqual(errors, [])
})
