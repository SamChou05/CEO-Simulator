// Exercise the complete workspace with local demo data and no live provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { demo } from '../server/demo.mjs'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const library = 'relay:workspace-layouts:v1'
const placement = 'relay:terminal-dock:v1'
const mapKey = (id, isDemo) => 'relay:map:v1:' + JSON.stringify([id, isDemo, null]) + ':positions'
const original = mapKey('demo', true)
const other = mapKey('another', false)

test('named workspace layouts restore the visible page, appearance and panes without moving work', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const assets = await workspaceBundle({ fonts: true, production: true })
  const second = makeProject('Second', '/second', 'main')
  second.id = 'another'
  second.workers = [{ id: 'Nova', name: 'Nova', role: 'Tester', skin: 0, chat: [] }]
  const snapshot = { projects: [demo(), second], online: true, signedIn: true, models: [] }
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.route('**/*', (r) => {
    const path = new URL(r.request().url()).pathname
    if (path === '/')
      return r.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/api/state') return r.fulfill({ json: snapshot })
    if (path !== '/relay.svg') errors.push(path)
    return r.fulfill({ status: 204 })
  })
  const get = (key) => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  const set = (key, value) =>
    page.evaluate(([k, v]) => localStorage.setItem(k, JSON.stringify(v)), [key, value])
  const mount = async (project, view) => {
    await page.goto('https://relay.invalid/')
    await page.evaluate(
      ({ project, view, snapshot }) => {
        if (project) {
          localStorage.setItem('relay:project', project)
          localStorage.setItem('relay:view', view)
        } else {
          Object.defineProperty(window, 'localStorage', {
            get() {
              throw new DOMException('Blocked', 'SecurityError')
            },
          })
        }
        window.EventSource = class {
          set onmessage(handler) {
            handler({ data: JSON.stringify(snapshot) })
          }
          close() {}
        }
      },
      { project, view, snapshot },
    )
    await page.addStyleTag({ content: assets('.css') })
    await page.addScriptTag({ content: assets('.js') })
    await page.locator('header h1').waitFor()
  }
  const button = (name) => page.getByRole('button', { name, exact: true })
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const name = page.getByRole('textbox', { name: 'Layout name' })
  const region = page.getByRole('region', { name: 'Saved layouts' })
  const failNextWrite = (key) =>
    page.evaluate((key) => {
      const write = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, v) {
        if (k === key) {
          Storage.prototype.setItem = write
          throw new DOMException('Full', 'QuotaExceededError')
        }
        write.call(this, k, v)
      }
    }, key)
  await page.goto('https://relay.invalid/')
  const terminalPrefs = { dock: true, height: 310 }
  await set(placement, terminalPrefs)
  await set('relay:prefs', {
    sidebarWidth: 305,
    chatWidth: 510,
    feed: false,
    dock: false,
    density: 'compact',
    room: 'night',
    labels: 'both',
  })
  await mount('demo', 'map')
  // Board sizing and zoom both follow ResizeObserver. Compare the final
  // rectangles instead of an intermediate frame between those updates.
  const card = () =>
    page.locator('[data-worker="Atlas"] > .map-card').evaluate(async (el) => {
      await document.fonts.ready
      let previous = '',
        stable = 0
      for (let frame = 0; frame < 90; frame++) {
        await new Promise(requestAnimationFrame)
        const box = el.getBoundingClientRect().toJSON()
        const next = JSON.stringify(box)
        stable = next === previous ? stable + 1 : 0
        if (stable >= 3 && box.width > 0) return box
        previous = next
      }
      throw new Error('Map size did not settle')
    })
  await button('Customize map').click()
  await button('Agent').click()
  await button('Grid').click()
  await button('Left').click()
  await button('Done').click()
  const divider = page.getByRole('separator', { name: 'Resize connections' })
  await divider.press('ArrowRight')
  const panelWidth = Number(await divider.getAttribute('aria-valuenow'))
  await button('Fit to view').click()
  await button('Move Atlas').press('ArrowRight')
  await button('Reset layout').waitFor()
  const initial = await get(original)
  const moved = await card()
  await settings()
  await button('Dark').click()
  await button('Teal').click()
  await name.fill('  Map review  ')
  await name.press('Enter')
  await button('Restore layout Map review').waitFor()
  await name.fill('map REVIEW')
  assert.ok(await button('Save layout').isDisabled())
  await button('Close settings').click()
  const [{ prefs, map }] = await get(library)
  assert.deepEqual((await get(library))[0].terminal, terminalPrefs)
  assert.deepEqual(map.positions, initial)
  assert.equal(map.zoom, 'fit')
  assert.equal(map.look.heading, 'agent')
  assert.equal(map.look.grid, 'lines')
  assert.equal(map.look.dock, 'left')
  assert.equal(map.look.inspectorWidth, panelWidth)
  assert.equal(prefs.chatWidth, 510)
  assert.equal(prefs.chatSide, 'right')
  assert.equal(prefs.sidebarWidth, 305)
  assert.equal(prefs.dock, false)
  assert.equal(prefs.feed, false)
  assert.equal(prefs.sidebar, true)
  assert.equal(prefs.theme, 'dark')
  assert.equal(prefs.color, 'Teal')
  assert.equal(prefs.labels, 'both')
  assert.equal(prefs.room, 'night')
  assert.equal(prefs.density, 'compact')
  assert.equal(prefs.keys, undefined)

  // Leave global settings and the new project metadata untouched on restore,
  // even if a bad local entry attempts to inject unrelated preferences.
  const metadata = {
    keys: { git: 'mod+4' },
    projectViews: { demo: { pin: true, order: ['Nova'] } },
    send: 'mod',
    savedViews: [{ id: 'a', page: 'tasks', name: 'Mine' }],
    sort: 'name',
    showDemo: true,
    start: 'last',
  }
  await set('relay:prefs', { ...metadata, sidebar: false, motion: false, chatSide: 'left' })
  const [layout] = await get(library)
  await set(placement, { dock: false })
  await set(library, [
    null,
    { ...layout, id: 'bad', name: 'Bad', prefs: { ...prefs, chatWidth: 4500 } },
    { ...layout, id: 'side', name: 'Side', prefs: { ...prefs, chatSide: 'bottom' } },
    { ...layout, id: 'shell', name: 'Shell', terminal: { dock: true, session: 'invalid' } },
    {
      ...layout,
      // Before side selection existed, saved layouts always put chat on the right.
      prefs: {
        ...prefs,
        chatSide: undefined,
        keys: {},
        projectViews: {},
        sort: 'manual',
        start: 'inbox',
        send: 'enter',
      },
    },
  ])
  const changed = [{ id: 'Nova', x: 0.4, y: 0.8 }]
  await set(original, changed)
  const zoom = original.replace(/:positions$/, ':zoom')
  await set(zoom, 140)
  await mount('demo', 'office')
  await settings()
  assert.equal(await button('Restore layout Bad').count(), 0)
  assert.equal(await button('Restore layout Side').count(), 0)
  assert.equal(await button('Restore layout Shell').count(), 0)
  await name.fill('Writing')
  await button('Save layout').click()
  // Reject the last map write after both positions and zoom have changed.
  // A failed restore must leave the previous workspace available for retry.
  await failNextWrite('relay:map-appearance:v1')
  await button('Restore layout Map review').click()
  await region.getByText(/Could not restore/).waitFor()
  assert.deepEqual(await get(original), changed)
  assert.equal(await get(zoom), 140)
  assert.deepEqual(await get(placement), { dock: false })
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'office')
  await button('Restore layout Map review').click()
  await page.locator('.team-map').waitFor()
  await page.getByTitle('Hide sidebar').waitFor()
  assert.deepEqual(await get(placement), terminalPrefs)
  assert.equal(await page.locator('.relay-terminal').count(), 0)
  assert.deepEqual(await get(original), initial)
  const after = await get('relay:prefs')
  for (const [key, value] of Object.entries({ ...metadata, ...prefs }))
    assert.deepEqual(after[key], value, key)
  assert.deepEqual(
    await page.evaluate(() => [
      localStorage.getItem('relay:view'),
      document.documentElement.dataset.theme,
      document.documentElement.style.getPropertyValue('--chat-size'),
    ]),
    ['map', 'dark', '510px'],
  )

  // Applying the width-free layout must remove the prior explicit sizes.
  await settings()
  await button('Restore layout Writing').click()
  await button('Play sample handoff').waitFor()
  const reset = await get('relay:prefs')
  assert.equal(reset.chatWidth, undefined)
  assert.equal(reset.sidebarWidth, undefined)
  assert.equal(reset.sidebar, false)
  assert.equal(reset.motion, false)
  assert.deepEqual(await get(placement), { dock: false })

  // Quick search uses the same layout and map data, including while the
  // map is already mounted and a command arrives before deferred results.
  const quick = async () => {
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByRole('combobox', { name: 'Search workspace' })
    await input.fill('Map review')
    return input
  }
  const search = await quick()
  await page.getByRole('option', { name: /Map review.*Saved layout/ }).waitFor()
  await search.press('Enter')
  await button('Reset layout').click()
  await button('Reset zoom').click()
  await button('Customize map').click()
  await button('Reset style').click()
  await button('Done').click()
  await button('Hide connections').click()
  assert.ok(await divider.isHidden())
  await settings()
  await name.fill('Full canvas')
  await button('Save layout').click()
  await region.getByText(/Connections hidden/).waitFor()
  await region.getByText(/Left panel/).waitFor()
  await button('Close settings').click()
  assert.equal(await button('Fit to view').getAttribute('aria-pressed'), 'false')
  assert.equal(await get(original), null)
  assert.notDeepEqual(await card(), moved)
  await (await quick()).press('Enter')
  await button('Reset layout').waitFor()
  assert.deepEqual(await get(original), initial)
  assert.equal(await button('Fit to view').getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.map-card').first().getAttribute('data-heading'), 'agent')
  assert.equal(await page.locator('.team-map').getAttribute('data-dock'), 'left')
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), panelWidth)
  assert.deepEqual(await card(), moved)

  await settings()
  await button('Restore layout Full canvas').click()
  await button('Show connections').waitFor()
  assert.ok(await divider.isHidden())
  await settings()
  await button('Remove layout Full canvas').click()
  await button('Confirm removal of Full canvas').click()
  await button('Close settings').click()

  // Even matching worker IDs cannot apply positions in a different project.
  await set(other, changed)
  await mount('another', 'list')
  await page.keyboard.press('ControlOrMeta+,')
  await page.getByLabel('Display name').fill('Still editing')
  await button('Workspace').click()
  await button('Restore layout Map review').click()
  await page.locator('.team-map').waitFor()
  assert.deepEqual(await get(other), changed)
  assert.equal(
    await page.locator('.team-map .map-zoom button[title="Fit to view"]').getAttribute('aria-pressed'),
    'false',
  )
  await button('Project').click()
  assert.equal(await page.getByLabel('Display name').inputValue(), 'Still editing')
  await button('Workspace').click()

  await page.setViewportSize({ width: 320, height: 568 })
  await button('Remove layout Writing').click()
  await button('Cancel removal').click()
  assert.equal((await get(library)).length, 2)
  await button('Remove layout Writing').click()
  await button('Confirm removal of Writing').click()
  assert.deepEqual(
    (await get(library)).map((row) => row.name),
    ['Map review'],
  )
  await name.fill('w'.repeat(60))
  await button('Save layout').click()
  assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth))

  // A failed write may live in memory, but cannot erase later durable changes.
  await failNextWrite(library)
  await name.fill('Draft layout')
  await button('Save layout').click()
  await region.getByText(/temporary in this tab/).waitFor()
  await set(library, [])
  await name.fill('Later')
  await button('Save layout').click()
  await region.getByText(/changed in another tab/).waitFor()
  assert.deepEqual(await get(library), [])

  // Some browsers deny the storage getter entirely. First-visit defaults
  // should still allow navigation and explain why a layout cannot be saved.
  await mount()
  await settings()
  await name.fill('Local layout')
  await button('Save layout').click()
  await region.getByText(/Could not access browser storage/).waitFor()
  assert.equal(await name.inputValue(), 'Local layout')
  assert.deepEqual(errors, [])
})
