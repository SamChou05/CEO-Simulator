import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { startTrace, traceService } from '../server/traces.mjs'
import { workflowService } from '../server/workflows.mjs'
import { workflowPayload } from '../server/workflow-induction.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const { outputFiles } = await build({
  absWorkingDir: root,
  stdin: {
    contents: `
      import { createRoot } from 'react-dom/client'
      import './src/style.css'
      import './src/workspace.css'
      import './src/themes.css'
      import Traces from './src/memory/Traces'
      createRoot(document.getElementById('root')).render(<Traces space="coding" name="Coding" close={()=>{}} />)
    `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true,
  format: 'esm',
  jsx: 'automatic',
  write: false,
  outdir: 'workflow-ui',
})

const draft = {
  title: 'Weekly inventory review',
  steps: ['Summarize stock changes.'],
  inputs: ['Current stock report'],
  checks: ['Verify totals.'],
  preferences: ['Lead with shortages.'],
}

async function fixture(t) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    t.skip('Install Playwright Chromium for workflow checks')
    return
  }
  const db = new DatabaseSync(':memory:')
  const failures = []
  t.after(async () => {
    await browser.close()
    db.close()
    assert.deepEqual(failures, [])
  })
  const traces = traceService(db)
  const sends = []
  const service = workflowService(
    db,
    {},
    {
      async induce(_workspace, _signal, { examples, account, beforeSend, onDispatch }) {
        beforeSend()
        onDispatch('gpt-5')
        sends.push({ account, payload: workflowPayload(examples) })
        return draft
      },
    },
  )
  const inspect = () => service.request({ action: 'inspect', space: 'coding' })
  const context = await browser.newContext({ offline: true, viewport: { width: 940, height: 680 } })
  const page = await context.newPage()
  page.on('pageerror', (error) => failures.push(error.message))
  page.setDefaultTimeout(5000)
  const requests = []
  const origin = 'https://relay.invalid'
  let unavailable = true
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = request.url()
    if (url === origin + '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url === origin + '/api/state') {
      if (unavailable) {
        unavailable = false
        return route.abort()
      }
      return route.fulfill({
        json: {
          accounts: [
            { provider: 'codex', id: 'default', online: false, signedIn: true, name: 'Default' },
            { provider: 'codex', id: 'work', name: 'Work', online: true, signedIn: true },
            { provider: 'claude', id: 'other', name: 'Other', online: true, signedIn: true },
          ],
        },
      })
    }
    if (![origin + '/api/desks/traces', origin + '/api/desks/workflows'].includes(url)) {
      failures.push(url)
      return route.abort()
    }
    const body = request.postDataJSON()
    requests.push(body)
    try {
      const target = url.endsWith('/traces') ? traces : service
      const result = await target.request(body, new AbortController().signal)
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
  const checkbox = (name) => page.getByRole('checkbox', { name, exact: true })
  const dialog = page.getByRole('dialog', { name: 'Workflow learning' })
  const opt = checkbox('Save workflow examples')
  const open = () => button('Workflow learning').click()
  const record = checkbox('Record run traces')
  const run = (project, period, location) => {
    const trace = startTrace(db, 'coding', {
      project,
      provider: 'codex',
      operation: 'coding',
      coverage: 'events',
    })
    trace.event('tool.started', { tool: 'file' })
    trace.end('succeeded', {
      example: {
        request: 'Summarize stock changes in the weekly inventory report for ' + period,
        result: 'Stock changes include shortages in ' + location + ' warehouse.',
      },
    })
  }
  await record.waitFor()
  return { page, button, checkbox, dialog, opt, open, record, run, requests, sends, inspect, service }
}

test('workflow learning is separate from traces, compares reviewed examples only and saves a local reference', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, button, dialog, opt, record, open, run, requests, sends, inspect } = ui
  assert.equal(requests.length, 1)
  await open()
  assert(await opt.isDisabled())
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await record.click()
  await open()
  assert.equal(await opt.isChecked(), false)
  run('launch', 'Before', 'Excluded')
  await opt.press('Space')
  await dialog.getByText('No examples yet').waitFor()
  run('launch', 'August', 'South')
  run('launch', 'September', 'North')
  run('other', 'October', 'East')
  await button('Refresh examples').click()
  await dialog.getByText('Examples · 3').waitFor()
  assert.doesNotMatch(await dialog.innerText(), /Excluded/)
  await dialog.locator('summary').filter({ hasText: 'September' }).press('Enter')
  await button('Add correction').click()
  const text = dialog.getByRole('textbox')
  await text.fill('Lead with shortages.')
  await page.keyboard.press('Escape')
  await button('Keep reviewing').click()
  assert.equal(await text.inputValue(), 'Lead with shortages.')
  await button('Save correction').click()
  await button('Select group').click()
  assert(await ui.checkbox('Select example 1').isDisabled())
  await button('Preview examples').click()
  await button('Check again').click()
  const accounts = dialog.getByRole('combobox')
  await accounts.waitFor()
  assert(await button('Send to Codex').isDisabled())
  assert.equal(await accounts.locator('option').count(), 2)
  await accounts.selectOption('work')
  await dialog.getByRole('region', { name: 'Selected examples' }).getByText('Lead with shortages.').waitFor()
  await dialog.getByText('Exact data').press('Enter')
  const preview = JSON.parse(await dialog.locator('pre').innerText())
  assert.match(JSON.stringify(preview), /Lead with shortages/)
  assert.doesNotMatch(JSON.stringify(preview), /October|East|Excluded/)
  assert.equal(sends.length, 0)
  await page.setViewportSize({ width: 360, height: 550 })
  assert(await dialog.locator('.memory-body').evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Send to Codex').click()
  await dialog.getByText('Review the draft').waitFor()
  assert.deepEqual(sends, [{ account: 'work', payload: preview }])
  assert.equal((await inspect()).saved.length, 0)
  await button('Save workflow').click()
  await dialog.getByText('Saved workflows · 1').waitFor()
  await button('Close workflow learning').click()
  await open()
  await dialog.getByText(draft.title, { exact: true }).first().click()
  await dialog.getByText(draft.checks[0]).waitFor()
  await opt.click()
  await dialog.getByText(/Turn on Save workflow examples/).waitFor()
  await button('Forget all examples').click()
  await dialog.getByText(/also removes/).waitFor()
  await button('Confirm removal').click()
  await dialog.getByText('Saved workflows · 1').waitFor({ state: 'detached' })
  assert.equal((await inspect()).examples.length, 0)
  assert.equal((await inspect()).saved.length, 0)
  assert.equal(sends.length, 1)
})

test('manual selection refuses a stale preview after a concurrent correction, with no model retry', async (t) => {
  const ui = await fixture(t)
  if (!ui) return
  const { page, button, dialog, opt, record, open, run, sends, inspect, service, checkbox } = ui
  await record.click()
  await open()
  await opt.click()
  await dialog.getByText('No examples yet').waitFor()
  run('launch', 'July', 'South')
  run('launch', 'August', 'West')
  await button('Refresh examples').click()
  await checkbox('Select example 2').check()
  await checkbox('Select example 1').check()
  await button('Preview examples').click()
  await button('Check again').click()
  await dialog.getByRole('combobox').selectOption('work')
  const { examples, revision } = await inspect()
  await service.request({
    space: 'coding',
    action: 'correct',
    id: examples[0].id,
    expected: revision,
    correction: 'Shorter summary.',
  })
  await button('Send to Codex').click()
  await dialog.getByRole('alert').waitFor()
  assert.equal(sends.length, 0)
  await button('Refresh examples').click()
  await dialog.getByText(/Corrected/).waitFor()
  assert(await button('Preview examples').isDisabled())
  await button('Select group').click()
  await button('Preview examples').click()
  assert.equal(await dialog.getByRole('combobox').inputValue(), 'work')
  await button('Send to Codex').click()
  await button('Dismiss draft').click()
  assert.equal((await inspect()).saved.length, 0)
  assert.equal(sends.length, 1)
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  await record.click()
  await record.click()
  await open()
  assert.equal(await opt.isChecked(), false)
})
