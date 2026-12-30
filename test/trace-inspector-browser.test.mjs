import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { startTrace, traceService } from '../server/traces.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { useState } from 'react'
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import { Switcher } from './src/desks/Switcher'
      import SpaceMenu from './src/panes/SpaceMenu'
      function Harness(){
        const [space, select] = useState('coding')
        const props = {select, refreshSnapshot:async()=>true}
        return space === 'coding' ? <Switcher {...props}/> : <SpaceMenu active={space} {...props}/>
      }
      createRoot(document.getElementById('root')).render(<Harness />)
    `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  write: false,
  outdir: 'trace-inspector',
})

const origin = 'https://relay.invalid'
const details = {
  provider: 'codex',
  operation: 'coding',
  coverage: 'events',
  model: 'gpt-5',
  project: 'private project',
}

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for the run trace checks')
    return
  }
  const db = new DatabaseSync(':memory:')
  let now = Date.now()
  const service = traceService(db, { clock: () => now })
  const failures = []
  t.after(async () => {
    await browser.close()
    db.close()
    assert.deepEqual(failures, [])
  })
  const context = await browser.newContext({ offline: true, viewport: { width: 1024, height: 720 } })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => failures.push(e.message))
  const requests = []
  let intercept
  await context.route('**/*', async (route) => {
    const request = route.request()
    if (request.url() === origin + '/relay.svg') return route.fulfill({ path: root + '/public/relay.svg' })
    if (request.url() === origin + '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (request.url() !== origin + '/api/desks/traces' || request.method() !== 'POST') {
      failures.push(request.url())
      return route.abort()
    }
    const body = request.postDataJSON()
    requests.push(body)
    try {
      const result = service.request(body)
      if (intercept) {
        const reply = intercept
        intercept = undefined
        return reply(route, result)
      }
      await route.fulfill({ json: { result } })
    } catch (error) {
      if (!error.status) failures.push(error.message)
      await route.fulfill({ status: error.status ?? 500, json: { error: error.message } })
    }
  })
  await page.goto(origin)
  for (const file of outputFiles.filter((file) => file.path.endsWith('.css')))
    await page.addStyleTag({ content: file.text })
  await page.addScriptTag({
    type: 'module',
    content: outputFiles.find((file) => file.path.endsWith('.js')).text,
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Run traces' })
  const toggle = dialog.getByRole('checkbox', { name: 'Record run traces' })
  const refresh = () => button('Refresh traces').click()
  await button('Switch workspace').click()
  await button('Run traces').click()
  await toggle.waitFor()
  return {
    db,
    page,
    button,
    dialog,
    toggle,
    refresh,
    requests,
    inspect: (space = 'coding') => service.request({ action: 'inspect', space }),
    advance: (days) => {
      now += days * 86400000
    },
    next: (reply) => {
      intercept = reply
    },
  }
}

test('Coding and pane menus inspect separate local traces with opt-in, retention and keyboard deletion', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { db, page, button, dialog, toggle, requests, refresh, inspect, advance } = ui
  assert.deepEqual(requests, [{ space: 'coding', action: 'inspect' }])
  assert.equal(await toggle.isChecked(), false)
  const keep = dialog.getByRole('combobox', { name: 'Keep traces for' })
  assert.equal(await keep.inputValue(), '30')
  await toggle.press('Space')
  await dialog.getByText(/After a run starts/).waitFor()
  assert(await toggle.evaluate((el) => document.activeElement === el))
  assert.deepEqual(requests.at(-1), {
    space: 'coding',
    action: 'settings',
    expected: 0,
    enabled: true,
    days: 30,
  })
  startTrace(db, 'coding', { provider: 'claude', operation: 'review', coverage: 'summary' }).end('failed')
  advance(8)
  const run = startTrace(db, 'coding', details)
  run.event('tool.started', { tool: 'command', item: 'private command' })
  run.event('change.applied', { revision: 5, count: 2, item: 'private name' })
  run.end('succeeded', { tokens: 87 })
  await refresh()
  await dialog.getByText('Review · Claude').click()
  await dialog.getByText(/Summary only/).waitFor()
  await dialog.getByText('Review · Claude').click()
  const summary = dialog.locator('summary').filter({ hasText: 'Coding · Codex' })
  await summary.press('Enter')
  await dialog.getByText(/Tool started · Command/).waitFor()
  assert.match(await dialog.innerText(), /Change applied · Count 2 · Revision 5/)
  assert.match(await dialog.innerText(), /Tokens\s+87/)
  assert.doesNotMatch(await dialog.innerText(), /private/)
  await keep.selectOption('7')
  assert.equal(inspect().days, 30)
  await page.keyboard.press('Escape')
  assert.equal(await keep.inputValue(), '30')
  await keep.selectOption('7')
  await button('Shorten retention').click()
  await dialog.getByText('Recent traces · 1').waitFor()
  assert.equal(inspect().days, 7)
  assert.equal(inspect().runs[0].id, run.id)
  await toggle.click()
  await dialog.locator('input:not(:checked)').waitFor()
  assert.equal(inspect().enabled, false)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await button('Run traces').evaluate((el) => document.activeElement === el), true)
  await button('Today').click()
  await button('Switch workspace · Today').click()
  await button('Run traces').click()
  await dialog.getByText('No traces saved here').waitFor()
  assert.equal(requests.at(-1).space, 'today')
  assert.equal(await keep.inputValue(), '30')
  await page.keyboard.press('Escape')
  await button('Coding').click()
  await button('Switch workspace').click()
  await button('Run traces').click()
  await summary.press('Enter')
  await page.setViewportSize({ width: 360, height: 550 })
  await button('Delete trace').waitFor()
  assert(await dialog.locator('.memory-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Delete trace').click()
  await page.keyboard.press('Escape')
  assert.equal(await button('Delete trace').evaluate((el) => document.activeElement === el), true)
  await button('Delete trace').click()
  await button('Confirm deletion').click()
  await dialog.getByText('No traces saved here').waitFor()
  assert.equal(requests.at(-1).id, run.id)
  assert.equal(inspect().runs.length, 0)
})

test('stale clear, lost acknowledgement and wrong workspace require inspection without replay', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { db, button, dialog, toggle, requests, refresh, inspect, next } = ui
  await toggle.click()
  await dialog.getByText(/After a run starts/).waitFor()
  const run = startTrace(db, 'coding', details)
  for (let i = 0; i < 130; i++) run.event('source.selected', { count: i })
  run.end('succeeded')
  await refresh()
  await dialog.getByText('Coding · Codex').click()
  await dialog.getByText(/Only the first 128 steps/).waitFor()
  await button('Delete all traces').click()
  startTrace(db, 'coding', details).end('cancelled')
  await button('Confirm deletion').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(inspect().runs.length, 2)
  await refresh()
  await dialog.getByText('Recent traces · 2').waitFor()
  await button('Delete all traces').click()
  next((route) => route.abort())
  await button('Confirm deletion').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(inspect().runs.length, 0)
  await refresh()
  await dialog.getByText('No traces saved here').waitFor()
  assert.equal(requests.filter((body) => body.action === 'forget').length, 2)
  assert.equal(await toggle.isChecked(), true)
  next((route) => route.fulfill({ json: { result: inspect('today') } }))
  await refresh()
  await dialog.getByRole('alert').waitFor()
  assert.equal(await toggle.count(), 0)
  await refresh()
  await toggle.waitFor()
  assert.equal(await toggle.isChecked(), true)
})
