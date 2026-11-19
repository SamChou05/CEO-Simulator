import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Store } from '../server/store.mjs'
import { readDesks, writeDesk } from '../server/desk-store.mjs'

// Isolate the calendar from the host shell so that we can run in specific time
// zones and on DST boundaries. Writes use the same SQLite adapter as the host.
test('Content board and week move posts with exact local dates, revisions and narrow layouts', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const db = new Store(':memory:')
  t.after(() => db.close())
  function save({ updatedAt, ...item }) {
    return writeDesk(db.db, { item, space: 'content', requestId: randomUUID() })
  }
  const { outputFiles } = await build({
    stdin: {
      resolveDir: fileURLToPath(new URL('..', import.meta.url)),
      loader: 'tsx',
      contents: `
        import {createRoot} from 'react-dom/client'
        import {ContentDesk} from './src/desks/ContentDesk'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        const root=createRoot(document.getElementById('root'))
        async function save(item) {
          const updated=await window.write(item)
          render()
          return updated
        }
        async function render(){
          const items=await window.load()
          root.render(<ContentDesk items={items} view={window.location.hash.slice(1)} save={save} open={window.edit} create={window.create}/>)
        }
        window.addEventListener('hashchange',render)
        render()
      `,
    },
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
  })
  const source = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const page = await browser.newPage({
    offline: true,
    timezoneId: 'America/Los_Angeles',
    viewport: { width: 1080, height: 800 },
  })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.clock.setFixedTime(new Date('2026-03-09T06:59:00Z'))
  const button = (name) => page.getByRole('button', { name })
  const region = (name) => page.getByRole('region', { name, exact: true })
  const load = () => readDesks(db.db).content
  const opened = []
  const created = []
  await page.exposeFunction('load', load)
  await page.exposeFunction('write', save)
  await page.exposeFunction('edit', (id) => opened.push(id))
  await page.exposeFunction('create', (defaults) => created.push(defaults))
  await page.route('**/*', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><body style="margin:0"><div id="root"></div>',
    }),
  )
  async function show(view) {
    await page.goto('https://relay.invalid/#' + view)
    await page.reload()
    await page.addStyleTag({ content: source('.css') })
    await page.addScriptTag({ content: source('.js') })
    await region(view === 'board' ? 'Editorial board' : 'Publishing week').waitFor()
  }
  async function fits() {
    for (const width of [280, 425, 780, 830, 1500]) {
      await page.setViewportSize({ width, height: 800 })
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(width))
    }
  }
  await show('board')
  await button('Add post to Scheduled').press('Enter')
  assert.deepEqual(created, [{ stage: 'scheduled', date: '2026-03-08' }])
  const initial = {
    id: randomUUID(),
    revision: 0,
    title: 'Spring release',
    body: 'Launch recap',
    stage: 'draft',
    date: '2026-03-08',
    label: 'Newsletter',
    archived: false,
  }
  save(initial)
  save({ ...initial, id: randomUUID(), title: 'Unplanned', date: '' })
  save({
    ...initial,
    id: randomUUID(),
    title: 'X'.repeat(160),
    label: 'Y'.repeat(80),
    body: 'Z'.repeat(50000),
  })
  await show('board')
  await fits()
  const from = button(/Spring release/)
  await from.press('Enter')
  assert.deepEqual(opened, [initial.id])
  await button(/Unplanned/).dragTo(region('Scheduled'))
  await page.getByRole('alert').waitFor()
  assert.equal(load().find((i) => i.title === 'Unplanned').stage, 'draft')
  await from.dragTo(region('Scheduled'))
  await region('Scheduled').getByText('Spring release', { exact: true }).waitFor()
  assert.equal(load().find((i) => i.id === initial.id).stage, 'scheduled')
  await show('calendar')
  await region('2026-03-08').getByText('Spring release', { exact: true }).waitFor()
  await region('No date').getByText('Unplanned').waitFor()
  await fits()
  await from.dragTo(region('2026-03-02'))
  await region('2026-03-02').getByText('Spring release', { exact: true }).waitFor()
  assert.equal(load().find((i) => i.id === initial.id).date, '2026-03-02')
  await button('Next week').click()
  await button('Add post for 2026-03-09').press('Enter')
  assert.deepEqual(created.at(-1), { date: '2026-03-09' })
  await page.getByLabel('Jump to date').fill('2027-01-01')
  await region('2026-12-28').waitFor()
  await show('calendar')
  await region('2027-01-03').waitFor()
  await button('Previous week').click()
  await region('2026-12-21').waitFor()
  await button('Today').click()
  await region('2026-03-02').waitFor()
  // A second writer wins instead of a drag from stale UI clobbering their edit.
  const updated = save({ ...load().find((i) => i.id === initial.id), title: 'Editor update' })
  await from.dragTo(region('2026-03-03'))
  await page.getByRole('alert').waitFor()
  assert.deepEqual(
    load().find((i) => i.id === initial.id),
    updated,
  )
  const jump = page.getByLabel('Jump to date')
  await jump.fill('9999-12-31')
  assert.ok(await button('Next week').isDisabled())
  await jump.fill('0001-01-01')
  assert.ok(await button('Previous week').isDisabled())
  assert.deepEqual(errors, [])
})
