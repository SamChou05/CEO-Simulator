import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

test('a proposal receipt in another tab lets me copy uncommitted JSON before opening its exact run', async (t) => {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Release', '/fixture', 'main')
  p.paused = true
  const worker = 'lead'
  p.workers = [{ id: worker, name: 'Ada', lead: true, role: 'Lead', skin: 0, chat: [] }]
  const step = {
    id: 'verify',
    title: 'Verify',
    worker,
    deps: [],
    codeDeps: [],
    context: '',
    expected: '',
    files: '',
    review: false,
  }
  const proposal = { id: 'draft', worker, goal: 'Publish', steps: [step], at: 2 }
  p.tasks.push({
    id: 'plan',
    title: 'Plan release',
    worker,
    status: 'blocked',
    at: 1,
    deps: [],
    planOnly: true,
    proposal,
  })
  p.issues.push({
    id: 'review',
    title: 'Review proposed mission',
    worker,
    kind: 'review',
    task: 'plan',
    proposalId: proposal.id,
    at: 2,
  })
  db.save(p)
  const c = new Coordinator(db, new EventEmitter())
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for mission recovery checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const context = await browser.newContext({ offline: true, viewport: { width: 1366, height: 850 } })
  context.setDefaultTimeout(10000)
  const actions = [],
    errors = []
  context.on('weberror', (e) => errors.push(e.error().message))
  await context.route('https://relay.invalid/**', async (route) => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const action = req.postDataJSON()
    actions.push(action.type)
    try {
      return route.fulfill({ json: { result: await c.action(action) } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await context.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
      }
      close() {}
    }
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text
        },
      },
    })
  })
  const publish = (page) => page.evaluate((s) => window.publish(s), c.snapshot())
  const button = (page, name) => page.getByRole('button', { name, exact: true })
  async function open() {
    const page = await context.newPage()
    await page.goto('https://relay.invalid/')
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.waitForFunction(() => !!window.publish)
    await publish(page)
    await button(page.getByRole('navigation'), /^Inbox/).click()
    await page.locator('.decision-row').filter({ hasText: p.issues[0].title }).click()
    await button(page, 'Edit and launch…').click()
    await button(page, 'Launch mission').waitFor()
    return page
  }
  const a = await open()
  const b = await open()
  await a.setViewportSize({ width: 320, height: 568 })
  await button(a, 'JSON').click()
  const editor = a.getByLabel('Workflow JSON', { exact: true })
  const text = JSON.stringify({ ...JSON.parse(await editor.inputValue()), goal: 'Keep my local wording' })
  await editor.fill(text)
  await editor.press('Control+Enter')
  await button(a, 'Apply to draft').focus()
  await button(b, 'Launch mission').click()
  await b.locator('.ms-picker select').waitFor()
  const [launched] = c.projects[0].missions
  // A newer run with the same title cannot steal the proposal destination.
  await c.action({
    type: 'launchMission',
    project: p.id,
    key: 'control',
    missionId: 'later',
    goal: proposal.goal,
    steps: [step],
  })
  await publish(a)
  await a.getByText(/This proposal already launched/).waitFor()
  assert.equal(await editor.inputValue(), text)
  await editor.press('Control+Enter')
  assert.equal(await button(a, 'Apply to draft').count(), 0)
  assert.equal(await button(a, 'Preview replacement').count(), 0)
  await button(a, 'Copy JSON').press('Enter')
  await a.waitForFunction(() => !!window.copied)
  assert.equal(await a.evaluate(() => JSON.parse(window.copied).goal), 'Keep my local wording')
  await button(a, 'Back to plan').click()
  await button(a, 'Discard edits').click()
  assert.equal(await a.locator('.ms-picker select').inputValue(), launched.id)
  assert.equal(launched.goal, 'Publish')
  assert.equal(c.projects[0].missions.length, 2)
  assert.deepEqual(actions, ['launchMission'])
  assert.deepEqual(errors, [])
})
