// Actual app, demo coordinator and temporary SQLite. No inference or real checkout.
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

async function orbit(t, width = 1440) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  const db = new Store(':memory:')
  t.after(() => db.close())
  const client = new EventEmitter()
  client.request = () => {
    throw Error('Demo should not contact a provider')
  }
  const relay = new Coordinator(db, client)
  relay.reset()
  const page = await browser.newPage({ offline: true, viewport: { width, height: width < 480 ? 680 : 850 } })
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const actions = []
  const publish = (snapshot = relay.snapshot()) => page.evaluate((s) => window.publish(s), snapshot)
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta name="viewport" content="width=device-width"><body style="margin:0"><div id="root"></div>',
      })
    if (path === '/relay.svg')
      return route.fulfill({ path: 'public/relay.svg', contentType: 'image/svg+xml' })
    if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
    if (path !== '/api/action') return route.abort()
    const action = route.request().postDataJSON()
    actions.push(action.type)
    try {
      assert.ok(['completionRule', 'complete'].includes(action.type))
      const result = await relay.action(action)
      await publish()
      return route.fulfill({ json: { result } })
    } catch (e) {
      errors.push(e.message)
      return route.fulfill({ status: 400, json: { error: e.message } })
    }
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate((initial) => {
    localStorage.setItem('relay:view', 'map')
    window.EventSource = class {
      set onmessage(callback) {
        window.publish = (s) => callback({ data: JSON.stringify(s) })
        window.publish(initial)
      }
      close() {}
    }
  }, relay.snapshot())
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('.team-map').waitFor()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const dialog = page.getByRole('dialog')
  const guide = page.getByRole('group', { name: 'Demo connection' })
  return { relay, page, button, dialog, guide, actions, errors, publish }
}

test('Orbit walkthrough triggers one simulated completion, received automatic update and exact Map receipt', async (t) => {
  const app = await orbit(t)
  if (!app) return
  const { page, relay, button, dialog, guide, actions, errors } = app
  const [p] = relay.projects
  const count = p.messages.length
  await button('Try a connection').click()
  await dialog.getByText('Review demo rule').waitFor()
  await dialog.getByText('Preview message', { exact: true }).click()
  await dialog.getByText('Title matches', { exact: true }).waitFor()
  assert.match(
    await dialog.getByRole('region', { name: 'Message preview' }).innerText(),
    /Build sign-in flow/,
  )
  assert.deepEqual(actions, [])
  await button('Save rule').click()
  await button('Open Nova’s task').waitFor()
  const [rule] = p.completionRules
  assert.deepEqual([rule.from, rule.to, rule.defer, rule.includeResult], ['Nova', 'Pip', false, false])
  assert.equal(p.messages.length, count)
  await button('Open Nova’s task').click()
  await button('Complete demo task').click()
  await button('Trace on Map').waitFor()
  assert.match(await guide.innerText(), /Received/)
  assert.equal(p.messages.length, count + 1)
  const [m] = p.messages
  assert.equal(m.completionRule, rule.id)
  assert.equal(m.state, 'received')
  assert.equal(m.to, 'Pip')
  await button('Trace on Map').click()
  const row = page.locator('.mi-row').filter({ hasText: 'Check keyboard navigation' })
  await row.waitFor()
  assert.ok(await row.evaluate((el) => el === document.activeElement))
  await row.press('Enter')
  await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
  assert.match(await dialog.innerText(), /Check keyboard navigation/)
  await page.keyboard.press('Escape')
  await button('Close demo guide').click()
  assert.equal(await guide.count(), 0)
  assert.equal(await button('Try a connection').count(), 0)
  assert.deepEqual(actions, ['completionRule', 'complete'])
  assert.deepEqual(errors, [])
})

test('phone guide requires explicit saving, respects deferred delivery and rejects a reset behind the editor', async (t) => {
  const app = await orbit(t, 320)
  if (!app) return
  const { page, relay, button, dialog, guide, actions, errors, publish } = app
  await button('Try a connection').click()
  const timing = dialog.locator('.rd-foot .rule-scope')
  await timing.getByText(/Simulates immediate delivery/).waitFor()
  assert.ok(
    await timing.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return box.top >= 0 && box.bottom <= innerHeight && el.scrollWidth <= el.clientWidth
    }),
  )
  await button('Cancel').click()
  await button('Review rule').waitFor()
  assert.deepEqual(actions, [])
  await button('Review rule').click()
  await button('Save rule').waitFor()
  relay.reset()
  await publish()
  await dialog.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Save rule').isDisabled())
  await button('Cancel').click()
  assert.deepEqual(actions, [])
  const changed = structuredClone(relay.snapshot())
  changed.projects[0].workers.find((w) => w.id === 'Pip').name = 'Replacement'
  await publish(changed)
  await button('Focus Replacement').waitFor()
  assert.equal(await button('Try a connection').count(), 0)
  await publish()
  await button('Try a connection').click()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('next')
  assert.equal(await timing.count(), 0)
  await button('Save rule').click()
  await button('Open Nova’s task').click()
  await button('Complete demo task').click()
  await button('Trace on Map').waitFor()
  assert.match(await guide.innerText(), /Next assignment/)
  const [p] = relay.projects
  const m = p.messages[0]
  assert.equal(m.state, 'sent')
  assert.equal(m.defer, true)
  assert.ok(await guide.evaluate((n) => n.scrollWidth <= n.clientWidth))
  await button('Trace on Map').click()
  await page.locator('.mi-row').filter({ hasText: 'Check keyboard navigation' }).waitFor()
  await button('View demo receipt').click()
  await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
  await page.keyboard.press('Escape')
  const ambiguous = structuredClone(relay.snapshot())
  ambiguous.projects[0].messages.push({ ...m, id: 'other-receipt' })
  await publish(ambiguous)
  await button('Inspect task').waitFor()
  assert.equal(await button('View demo receipt').count(), 0)
  assert.deepEqual(actions, ['completionRule', 'complete'])
  assert.deepEqual(errors, [])
})
