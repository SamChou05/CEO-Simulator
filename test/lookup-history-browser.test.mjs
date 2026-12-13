import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { prepareLookup, recordLookup } from '../server/project-lookup.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('Activity can open an older returned passage in another project without requesting history twice', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 900 } })
  page.setDefaultTimeout(5500)
  const requests = [],
    errors = []
  page.on('pageerror', (error) => errors.push(error.message))

  const projects = ['Garden', 'Bakery'].map((name) => makeProject(name, '/fixture/' + name, 'main'))
  const history = {}
  const at = Date.now() - 1000
  for (const p of projects) {
    const worker = { id: 'ada', name: 'Ada', role: 'Engineer', chat: [], skin: 1 }
    p.workers.push(worker)
    // Same local IDs, title and time. Only Bakery's returned passage belongs here.
    const text =
      'Before excerpt. ' + 'a'.repeat(120) + p.name + ' recipe ' + 'b'.repeat(380) + 'After excerpt.'
    const decision = { id: 'rule', at, text, decision: true, revision: 2 }
    p.notes.push(decision)
    const response = prepareLookup(p, { query: 'recipe' })
    const sink = {
      observe(_, row) {
        history[p.id] = [{ ...row, id: 'same', at }]
      },
    }
    recordLookup(sink, p, worker, response)
    p.events = [{ id: 'latest', kind: 'task', text: 'More recent activity', at: at + 1 }]
    p.notes = [{ ...decision, revision: 3, text: 'New ' + p.name + ' instruction', history: [decision] }]
  }
  const snapshot = { projects, online: false }
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/relay.svg') return route.fulfill({ status: 204 })
    if (path === '/api/state') return route.fulfill({ json: snapshot })
    if (path === '/api/action') {
      const action = route.request().postDataJSON()
      if (action.type === 'history') {
        requests.push(action.project)
        return route.fulfill({ json: { result: history[action.project] } })
      }
    }
    errors.push(path)
    await route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((s) => {
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (value) => fn({ data: JSON.stringify(value) })
        window.publish(s)
      }
      close() {}
    }
  }, snapshot)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const button = (name) => page.getByRole('button', { name, exact: true })
  await button('Expand activity').press('Enter')
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Brief lookups').press('Enter')
  const rows = page.locator('.records .event-row')
  await rows.filter({ hasText: 'Garden' }).waitFor()
  await rows.filter({ hasText: 'Bakery' }).press('Enter')
  assert.equal(await rows.count(), 2)
  const receipt = page.getByRole('dialog', { name: 'Brief lookup' })
  await receipt.getByText('Excerpt only.').waitFor()
  assert.match(await receipt.innerText(), /v2.*now v3.*Bakery recipe/s)
  assert.doesNotMatch(await receipt.innerText(), /Garden|Before excerpt|After excerpt|New Bakery/)
  assert.ok(await receipt.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('View current decision').press('Enter')
  await page.getByText('New Bakery instruction', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await receipt.waitFor()

  // A duplicate in the new snapshot cannot be resolved from an old cached hit.
  const p = projects[1]
  p.events = [...history[p.id], ...history[p.id]]
  await page.evaluate((s) => window.publish(s), snapshot)
  await receipt.getByText('This lookup receipt is unavailable.').waitFor()
  assert.doesNotMatch(await receipt.innerText(), /Bakery recipe/)
  assert.deepEqual(requests.sort(), projects.map((p) => p.id).sort())
  assert.deepEqual(errors, [])
})
