import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { briefReceipt, updateBrief } from '../server/project-brief.mjs'
import { makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function destination(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  for (const other of [false, true]) {
    const p = makeProject('Docs', other ? '/other' : '/destination', 'main')
    p.paused = true
    p.workers = ['author', 'editor', 'writer'].map((id, skin) => ({
      id,
      name: 'Sky',
      skin,
      role: 'Editor',
      chat: [],
      codex: p.id + id,
    }))
    p.notes = ['format', 'style'].map((id) => ({ id, text: 'Use ' + id, at: 1, decision: true }))
    const previous = briefReceipt(p)
    p.tasks = (other ? ['one'] : ['one', 'two', 'pinned', 'order']).map((id, i) => {
      const worker = i === 1 ? 'editor' : 'writer'
      const attempt = 'source-' + id
      return {
        id,
        title: other ? 'Other project' : i < 2 ? 'Publish guide' : id,
        worker,
        at: 2,
        status: 'waiting',
        deps: [],
        expected: p.cwd + ' outcome ' + id,
        attempts: [
          {
            id: attempt,
            worker: 'author',
            turn: 'turn-' + id,
            cwd: p.cwd,
            status: 'failed',
            startedAt: 1,
            endedAt: 2,
          },
        ],
        moveNote: {
          worker,
          attempt,
          holdForBrief: true,
          previewMatched: true,
          atMove: id === 'order' ? { ...previous, decisions: [...previous.decisions].reverse() } : previous,
        },
        ...(id === 'pinned' && { decisionRefs: [previous.decisions[0]] }),
      }
    })
    updateBrief(p, { ...p.brief, expectedRevision: 1, goals: 'New guidance' }, 3)
    db.save(p)
  }
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: t.mock.fn(async () => ({ turn: { id: 'native' } })),
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  return { c, client }
}

test('Attention groups only matching holds, while Inbox and Overview retain exact task routes', async (t) => {
  const { c, client } = destination(t)
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for destination guidance checks')
  }
  t.after(() => browser.close())
  const output = await workspaceBundle()
  const page = await browser.newPage({ offline: true, viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(4500)
  const errors = [],
    actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const action = route.request().postDataJSON()
    actions.push(action)
    try {
      return route.fulfill({ json: { result: await c.action(action) } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
      }
      close() {}
    }
  })
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const show = () => page.evaluate((s) => window.publish(s), c.snapshot())
  await page.waitForFunction(() => !!window.publish)
  await show()

  const nav = (name) => page.getByRole('navigation').getByRole('button', { name }).press('Enter')
  const hint = 'Review together · 2 tasks'
  const panel = page.getByRole('dialog')
  const outcomes = ['/destination outcome one', '/destination outcome two']
  async function verifyRows(rows) {
    await rows.first().waitFor()
    assert.equal(await rows.count(), 5)
    const matches = rows.filter({ hasText: 'Publish guide' })
    assert.equal(await matches.count(), 2)
    assert.equal(await rows.filter({ hasText: hint }).count(), 2)
    assert.equal(await matches.filter({ hasText: hint }).count(), 2)
    for (const [index, id] of ['one', 'two'].entries()) {
      const row = matches.and(page.getByRole('button', { name: new RegExp('#' + id + ' · ' + hint) }))
      await row.press('Enter')
      const outcome = panel.getByText(/^\/destination outcome/)
      await outcome.waitFor()
      assert.equal(await outcome.innerText(), outcomes[index])
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
    }
  }
  await nav(/^Overview/)
  const needs = page.getByRole('region', { name: 'Needs you' })
  await needs.locator('.ov-more').press('Enter')
  await verifyRows(needs.locator('.ov-main'))
  await nav(/^Inbox/)
  await verifyRows(page.locator('.decision-row'))
  await page.locator('.inbox-attention').press('Enter')
  const cards = page.locator('.ac-preview')
  await cards.first().waitFor()
  const group = cards.filter({ hasText: 'Shared guidance changed for 2 tasks' })
  assert.equal(await group.count(), 1)
  assert.equal(await cards.count(), 4)
  for (const title of ['Other project', 'order', 'pinned'])
    assert.equal(await cards.filter({ hasText: title }).count(), 1)
  await group.press('Enter')
  const detail = page.locator('.ac-detail')
  const open = detail.getByRole('button', { name: /Review shared guidance/ })
  await open.first().waitFor()
  assert.equal(await open.count(), 2)
  assert.equal(await detail.getByRole('checkbox').count(), 0)
  const route = (worker, task) =>
    detail.getByRole('button', {
      name: `Review shared guidance · Sky · ${worker} · Publish guide · ${task}`,
      exact: true,
    })
  assert.equal(await route('writer', 'one').count(), 1)
  await route('editor', 'two').press('Enter')
  await panel.getByText(outcomes[1], { exact: true }).waitFor()
  await panel.getByText('Review shared guidance', { exact: true }).press('Enter')
  await panel.getByText('Review together', { exact: true }).press('Enter')
  const extra = panel.getByRole('group', { name: 'Additional tasks' }).getByRole('checkbox')
  await extra.waitFor()
  assert.equal(await extra.isChecked(), false)
  await extra.press('Space')
  assert.deepEqual(actions, [])
  const sent = page.waitForResponse('**/api/action')
  await panel.getByRole('button', { name: 'Confirm guidance for 2 tasks' }).press('Enter')
  const response = await sent
  assert.equal(response.status(), 200, errors.join('\n'))
  assert.deepEqual((await response.json()).result, ['two', 'one'])
  const project = c.projects.find((p) => p.cwd === '/destination')
  assert.equal(actions.length, 1)
  assert.equal(actions[0].project, project.id)
  assert.equal(actions[0].type, 'confirmMoveBriefs')
  assert.deepEqual(
    actions[0].items.map(({ task, worker }) => [task, worker]),
    [
      ['two', 'editor'],
      ['one', 'writer'],
    ],
  )
  assert.deepEqual(
    c.projects.flatMap((p) => p.tasks.filter((t) => t.moveNote.confirmedBrief).map((t) => [p.cwd, t.id])),
    [
      ['/destination', 'one'],
      ['/destination', 'two'],
    ],
  )
  await show()
  await page.locator('.decision-row').filter({ hasText: hint }).first().waitFor({ state: 'detached' })
  assert.equal(await page.locator('.decision-row').count(), 3)
  assert.equal(client.rpc.mock.callCount(), 0)
  assert.deepEqual(errors, [])
})
