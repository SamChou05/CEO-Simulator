import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { readDesks, writeDesk } from '../server/desk-store.mjs'
import { Store } from '../server/store.mjs'

// Exercise the view and SQLite store directly. The host suite covers the
// HTTP transport, editor and switching between workspaces.
test('Operations handles local deadlines, keyboard completion and concurrent board edits', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const store = new Store(':memory:')
  t.after(() => store.close())
  const write = (item) => writeDesk(store.db, { space: 'operations', item, requestId: crypto.randomUUID() })
  const read = () => readDesks(store.db).operations
  const add = (title, stage, date = '', label = '') =>
    write({
      id: crypto.randomUUID(),
      revision: 0,
      title,
      body: '',
      stage,
      date,
      label,
      archived: false,
    })
  const { outputFiles } = await build({
    stdin: {
      contents: `
        import {createRoot} from 'react-dom/client'
        import './src/style.css'
        import './src/workspace.css'
        import './src/themes.css'
        import { OperationsDesk } from './src/desks/OperationsDesk'
        const root = createRoot(document.getElementById('root'))
        window.show = async (view='list') => {
          const items = await window.read()
          const save = async (item) => {
            const result = await window.write(item)
            await window.show(view)
            return result
          }
          root.render(<OperationsDesk items={items} view={view} save={save}
            open={id => window.opened=id} create={values => window.defaults=values}/>)
        }
        window.show()
      `,
      loader: 'tsx',
      resolveDir: fileURLToPath(new URL('../', import.meta.url)),
    },
    minify: true,
    jsx: 'automatic',
    write: false,
    bundle: true,
    outdir: 'memory',
  })
  const page = await browser.newPage({
    viewport: { width: 1024, height: 820 },
    timezoneId: 'America/Los_Angeles',
    offline: true,
  })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(4000)
  await page.clock.install({ time: new Date('2026-03-08T07:59:40Z') })
  await page.clock.pauseAt(new Date('2026-03-08T07:59:58Z'))
  await page.setContent('<!doctype html><body style="margin:0"><div id="root"></div>')
  await page.exposeFunction('read', read)
  await page.exposeFunction('write', ({ updatedAt, ...item }) => write(item))
  for (const f of outputFiles) {
    if (f.path.endsWith('.js')) await page.addScriptTag({ content: f.text })
    else await page.addStyleTag({ content: f.text })
  }
  const section = (name) => page.getByRole('region', { name, exact: true })
  const btn = (name) => page.getByRole('button', { name })
  const show = (view) => page.evaluate((v) => window.show(v), view)
  await page.getByText('No tasks yet').waitFor()
  const first = add('Renew business license', 'todo', '2026-03-07', 'Lee')
  add('Budget', 'doing', '2026-03-09', 'Will')
  add('Review invoices', 'blocked')
  add('Permissions', 'blocked', '2026-03-07')
  add('Payroll', 'blocked', '2026-03-03')
  add('All hands', 'todo', '2026-03-06')
  add('Tools policy', 'todo', '2026-03-08')
  add('Office move', 'done', '2026-03-08')
  add('Reorder stock', 'todo')
  await show('list')
  await section('Today').waitFor()
  assert.deepEqual(await page.locator('.ops-heading h3').allTextContents(), [
    'Blocked',
    'Overdue',
    'Today',
    'Upcoming',
    'No due date',
    'Done',
  ])
  assert.deepEqual(await section('Blocked').locator('.ops-title').allTextContents(), [
    'Payroll',
    'Permissions',
    'Review invoices',
  ])
  // The next local day has only 23 hours. Both rollovers must happen without a reload.
  await page.clock.runFor(2500)
  await section('Today').getByText('Tools policy').waitFor()
  await page.clock.runFor(23 * 60 * 60 * 1000)
  await section('Today').getByText('Budget').waitFor()
  await btn(/^Open task Renew business license/).press('Enter')
  assert.equal(await page.evaluate(() => window.opened), first.id)
  await btn('Mark Renew business license done').press('Space')
  await section('Done').getByText('Renew business license').waitFor()
  assert.equal(read()[0].stage, 'done')
  await btn('Reopen Renew business license').click()
  await section('Overdue').getByText('Renew business license').waitFor()
  await show('board')
  await btn('Add task to In progress').click()
  assert.deepEqual(await page.evaluate(() => window.defaults), { stage: 'doing' })
  await btn(/^Open task Renew business license/).dragTo(section('In progress'))
  await section('In progress').getByText('Renew business license').waitFor()
  assert.equal(read()[0].stage, 'doing')
  const { updatedAt, ...latest } = read()[0]
  write({ ...latest, body: 'Updated in another window' })
  await btn('Mark Renew business license done').click()
  await page.getByRole('alert').waitFor()
  assert.equal(read()[0].body, 'Updated in another window')
  assert.equal(read()[0].stage, 'doing')
  add('M'.repeat(160), 'blocked', '2026-03-04', 'W'.repeat(80))
  for (const view of ['board', 'list']) {
    await show(view)
    await page.getByText('M'.repeat(160)).waitFor()
    for (const width of [280, 426, 656, 826, 1500]) {
      await page.setViewportSize({ width, height: 820 })
      const fits = await page.locator('.ops-desk').evaluate((n) => n.scrollWidth <= n.clientWidth)
      assert.ok(fits, view + ' at ' + width)
    }
  }
  assert.deepEqual(errors, [])
})
