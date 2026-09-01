import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { usageGate } from '../server/usage/index.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Checkout', '/fixture', 'main')
  p.paused = true
  p.tasks = [{ id: 'root', worker: 'lead', title: 'Release', status: 'completed', deps: [], at: 1 }]
  p.workers = ['lead', 'first-abc123', 'other-abc123'].map((id, skin) => ({
    id,
    skin,
    role: 'Developer',
    name: skin ? 'Ari' : 'Lead',
    chat: [],
  }))
  p.usage = {
    limits: { concurrent: 0, turns: 2, peer: 0 },
    roots: { 'task:root': { turns: 2, total: 2, peer: 1 } },
    workers: {},
    waits: {},
  }
  for (const w of p.workers.slice(1)) {
    const m = {
      id: 'm-' + w.id,
      at: 2,
      kind: 'handoff',
      text: 'Check the release',
      failed: false,
      state: 'sent',
      receivedAt: 3,
      from: 'lead',
      to: w.id,
      usageRoot: 'task:root',
    }
    p.messages.push(m)
    p.issues.push({
      id: 'review-' + w.id,
      kind: 'failed',
      worker: w.id,
      message: m.id,
      closed: 'Resume',
      title: 'Delivery failed',
      at: 4,
    })
    usageGate(p, w, undefined, m)
  }
  db.save(p)
  return new Coordinator(db, new EventEmitter())
}

test('Usage dispatches one dismissal per retry and replays its key after an ambiguous response', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium for retry review')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle({ fonts: true, production: true })
  for (const width of [320, 1400])
    await t.test(width + 'px', async (t) => {
      const relay = fixture(t)
      const [project] = relay.projects
      const page = await browser.newPage({
        offline: true,
        viewport: { width, height: width === 320 ? 568 : 820 },
      })
      t.after(() => page.close())
      page.setDefaultTimeout(4500)
      const errors = [],
        calls = [],
        replies = []
      page.on('pageerror', (e) => errors.push(e.message))
      const hold = Promise.withResolvers()
      t.after(() => hold.resolve())
      await page.route('**/*', async (route) => {
        const req = route.request()
        const path = new URL(req.url()).pathname
        if (path === '/')
          return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
        if (path === '/relay.svg') return route.fulfill({ status: 204 })
        if (path === '/api/state') return route.fulfill({ json: relay.snapshot() })
        const action = path === '/api/action' && req.postDataJSON()
        if (action.type !== 'dismissRetry') {
          errors.push(action || path)
          return route.abort()
        }
        calls.push(action)
        try {
          const result = await relay.action(action)
          replies.push(result)
          if (replies.length === 1) {
            await hold.promise
            return route.abort()
          }
          return route.fulfill({ json: { result } })
        } catch (e) {
          errors.push(e.message)
          return route.fulfill({ status: 409, json: { error: e.message } })
        }
      })
      await page.goto('https://relay.invalid/')
      await page.evaluate((data) => {
        window.EventSource = class {
          set onmessage(fn) {
            window.publish = (s) => fn({ data: JSON.stringify(s) })
            window.publish(data)
          }
          close() {}
        }
      }, relay.snapshot())
      await page.addStyleTag({ content: output('.css') })
      await page.addScriptTag({ content: output('.js') })
      const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
      const button = (name, scope = page) => scope.getByRole('button', { name, exact: true })
      await button('Project tools').click()
      await button('Usage').click()
      const row = (worker) => page.locator('.usage-retry').filter({ hasText: 'Ari · ' + worker })
      const a = row('first-abc123'),
        b = row('other-abc123')
      const confirm = (s) => button('Confirm dismissal', s)
      const dismiss = (s) => button('Dismiss retry', s)
      const focused = (el) => el.evaluate((node) => document.activeElement === node)
      await dismiss(a).press('Enter')
      assert.ok(await focused(button('Keep retry', a)))
      await page.keyboard.press('Enter')
      assert.ok(await focused(dismiss(a)))
      await page.keyboard.press('Enter')
      await page.keyboard.press('Tab')
      assert.ok(await focused(confirm(a)))
      await page.keyboard.down('Space')
      // Replace the reviewed claim while a key is held on the old control.
      const original = project.messages[0]
      original.failed = true
      original.receivedAt = 6
      project.issues.unshift({ ...project.issues[0], id: 'renewed', at: 7, closed: undefined })
      await relay.action({ project: project.id, type: 'resolve', id: 'renewed', answer: 'Resume', key: id() })
      await publish()
      await dismiss(a).waitFor()
      await page.keyboard.up('Space')
      assert.ok(await focused(a.locator('.usage-retry-source')))
      await page.keyboard.press('Tab')
      assert.ok(await focused(dismiss(a)))
      assert.equal(calls.length, 0)

      // A double click while the first request is in flight must not repeat
      // the action. Lose only the response, after committing the dismissal.
      await dismiss(b).click()
      await confirm(b).dblclick()
      await button('Dismissing…', b).waitFor()
      assert.equal(calls.length, 1)
      if (width === 1400) await dismiss(a).focus()
      hold.resolve()
      await confirm(b).waitFor()
      assert.ok(await focused(width === 1400 ? dismiss(a) : confirm(b)))
      await confirm(b).press('Enter')
      await b.waitFor({ state: 'hidden' })
      assert.ok(await focused(a.locator('.usage-retry-source')))
      assert.equal(calls.length, 2)
      assert.deepEqual(calls[0], calls[1])
      assert.equal(calls[0].expectedIssue, 'review-other-abc123')
      assert.equal(original.dismissed, undefined)

      await dismiss(a).press('Enter')
      assert.ok(await a.evaluate((el) => el.scrollWidth <= el.clientWidth))
      await confirm(a).press('Enter')
      await a.waitFor({ state: 'hidden' })
      assert.ok(await focused(page.locator('.usage-switch [aria-pressed=true]')))
      assert.equal(calls[2].expectedIssue, 'renewed')
      assert.notEqual(calls[2].key, calls[0].key)
      assert.deepEqual(replies, ['m-other-abc123', 'm-other-abc123', 'm-first-abc123'])
      assert.equal(project.events.filter((e) => e.text === 'Dismissed a handoff retry').length, 2)
      assert.deepEqual(errors, [])
    })
})
