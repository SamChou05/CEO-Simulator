import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const prefs = 'relay:prefs'
const files = 'relay:files-dock:v1'
const terminal = 'relay:terminal-dock:v1'
const key = 'relay:map:v1:["garden",false,null]'
const positions = key + ':positions'
const zoom = key + ':zoom'
const style = 'relay:map-appearance:v1'
const layouts = 'relay:workspace-layouts:v1'

test('Starter layouts can be tried and undone without moving agents, opening tools or removing drafts', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const assets = await workspaceBundle({ fonts: true, production: true })
  const project = makeProject('Garden', '/fixture/garden', 'main')
  project.id = 'garden'
  project.workers = ['Nova', 'Pip'].map((name, skin) => ({
    id: name,
    name,
    role: 'Engineer',
    skin,
    chat: [],
  }))
  const snapshot = { projects: [project], online: true, signedIn: true, models: [] }
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path !== '/relay.svg') errors.push(path)
    return route.fulfill({ status: 204 })
  })
  await page.goto('https://relay.invalid/')
  const set = (k, v) =>
    page.evaluate(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [k, v])
  const get = (k) => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), k)
  const initialPositions = [{ id: 'Nova', x: 0.25, y: 0.73 }]
  const look = {
    heading: 'role',
    grid: 'lines',
    tone: 'sand',
    avatars: true,
    model: false,
    account: true,
    checkout: false,
    dock: 'left',
    collapsed: false,
    inspectorWidth: 320,
  }
  const filesPrefs = { side: 'right', width: 495 }
  const termPrefs = { dock: false, height: 325 }
  await set(prefs, {
    dock: false,
    chatSide: 'left',
    chatWidth: 560,
    sidebar: true,
    feed: true,
    theme: 'dark',
    color: 'Teal',
    density: 'comfortable',
  })
  await set(positions, initialPositions)
  await set(zoom, 140)
  await set(style, look)
  await set(files, filesPrefs)
  await set(terminal, termPrefs)
  await page.evaluate((initial) => {
    localStorage.setItem('relay:view', 'list')
    window.EventSource = class {
      set onmessage(fn) {
        fn({ data: JSON.stringify(initial) })
      }
      close() {}
    }
    window.WebSocket = class {
      constructor() {
        throw new Error('Unexpected shell connection')
      }
    }
    window.moves = 0
    window.addEventListener('relay:map-layout', () => window.moves++)
  }, snapshot)
  await page.addStyleTag({ content: assets('.css') })
  await page.addScriptTag({ content: assets('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const use = (name) => button('Use ' + name).click()
  const undo = page.getByRole('button', { name: /^Undo (Team canvas|Code review|Activity watch)$/ })
  const starters = page.getByRole('region', { name: 'Starter layouts' })
  const layoutName = page.getByLabel('Layout name')
  const tools = page.locator('.files-view,.relay-terminal,.shade.drawer')
  await page.locator('header h1').waitFor()
  await settings()
  assert.equal(await starters.getByRole('button').count(), 6)
  await use('Team canvas')
  await button('Show connections').waitFor()
  await page.getByTitle('Show sidebar').waitFor()
  assert.equal(await button('Fit to view').getAttribute('aria-pressed'), 'true')
  assert.equal((await get(prefs)).theme, 'dark')
  assert.equal((await get(prefs)).color, 'Teal')
  assert.deepEqual(await get(style), { ...look, collapsed: true })
  assert.deepEqual(await get(positions), initialPositions)
  assert.equal(await page.evaluate(() => window.moves), 0)
  assert.equal(await get(layouts), null)

  // A later manual move and theme change must survive Undo.
  await button('Move Nova').press('ArrowRight')
  const moved = await get(positions)
  assert.notDeepEqual(moved, initialPositions)
  const moves = await page.evaluate(() => window.moves)
  await settings()
  await button('Rose').click()
  await undo.click()
  await page.getByTitle('Hide sidebar').waitFor()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'list')
  assert.deepEqual(await get(style), look)
  assert.equal(await get(zoom), 140)
  assert.equal((await get(prefs)).color, 'Rose')
  assert.deepEqual(await get(positions), moved)
  assert.equal(await page.evaluate(() => window.moves), moves)

  await page.keyboard.press('ControlOrMeta+,')
  const projectName = page.getByLabel('Display name')
  await projectName.fill('Draft only')
  await button('Workspace').click()
  await layoutName.fill('Team canvas')
  await use('Code review')
  await starters.getByRole('status').waitFor()
  assert.equal(await layoutName.inputValue(), 'Team canvas')
  assert.deepEqual(await get(files), { side: 'left', width: 360 })
  const compact = await get(prefs)
  assert.equal(compact.dock, true)
  assert.equal(compact.chatWidth, 380)
  assert.equal(compact.chatSide, 'right')
  assert.equal(compact.density, 'compact')
  assert.equal(compact.sidebar, false)
  assert.equal(compact.feed, false)
  assert.equal(await tools.count(), 0)
  await undo.click()
  assert.equal(await layoutName.inputValue(), 'Team canvas')
  assert.deepEqual(await get(files), filesPrefs)
  assert.equal((await get(prefs)).chatWidth, 560)
  assert.equal((await get(prefs)).chatSide, 'left')
  await button('Save layout').click()
  await button('Restore layout Team canvas').waitFor()
  await layoutName.fill('team CANVAS')
  assert.ok(await button('Save layout').isDisabled())
  await button('Project').click()
  assert.equal(await projectName.inputValue(), 'Draft only')
  await button('Close settings').click()

  await settings()
  await use('Activity watch')
  await page.locator('.office').waitFor()
  await page.locator('.feed').waitFor()
  await page.getByTitle('Hide sidebar').waitFor()
  assert.equal(await tools.count(), 0)
  await page.keyboard.press('ControlOrMeta+k')
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  await input.fill('Team canvas')
  await page.getByRole('option', { name: /Team canvas.*Saved layout/, selected: true }).waitFor()
  await page.getByRole('option', { name: /Team canvas.*Preview starter layout/, selected: false }).waitFor()
  await input.press('Enter')
  await page.locator('.office').waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'list')

  await page.setViewportSize({ width: 320, height: 568 })
  await settings()
  assert.equal(await undo.count(), 0)
  assert.ok(await starters.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await use('Team canvas')
  await button('Fit to view').waitFor()
  await settings()
  assert.ok(await starters.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await undo.click()
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'list')
  assert.deepEqual(await get(terminal), termPrefs)
  assert.deepEqual(await get(positions), moved)
  assert.equal(await tools.count(), 0)
  assert.deepEqual(errors, [])
})
