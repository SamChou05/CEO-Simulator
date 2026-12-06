import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { makeProject } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

function project(name) {
  const p = makeProject(name, '/fixture/' + name, 'main')
  p.id = name
  p.workers.push({ id: 'ada', name: 'Ada', role: 'Developer', skin: 1, chat: [] })
  return p
}

async function workspace(t, projects) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium')
  }
  const output = await workspaceBundle({ production: true })
  const page = await browser.newPage({ offline: true, viewport: { width: 1400, height: 900 } })
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' }),
  )
  await page.goto('https://relay.invalid/')
  // Hold each read until explicitly answered, including after leaving Activity.
  await page.evaluate((projects) => {
    window.calls = []
    window.fetch = (url, init) =>
      new Promise((resolve) => {
        const { type, project, incremental, after } = JSON.parse(init.body)
        window.calls.push({ url, type, project, incremental, after, resolve })
      })
    window.EventSource = class {
      set onmessage(fn) {
        window.publish = (projects) => fn({ data: JSON.stringify({ projects, online: false }) })
        window.disconnect = () => this.onerror()
        window.publish(projects)
      }
      close() {}
    }
  }, projects)
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const nav = async (name) => (await workspaceLink(page, name)).click()
  const rows = page.locator('.records .event-row')
  const publish = (projects) => page.evaluate((projects) => window.publish(projects), projects)
  let count = 0
  const reads = async (expected) => {
    const start = count
    count += Object.keys(expected).length
    await page.waitForFunction((n) => window.calls.length >= n, count)
    const batch = await page.evaluate(
      (start) => window.calls.slice(start).map(({ resolve, ...data }) => data),
      start,
    )
    assert.equal(batch.length, count - start)
    const replies = {}
    for (const [offset, call] of batch.entries()) {
      assert.ok(Object.hasOwn(expected, call.project))
      assert.deepEqual(call, {
        url: '/api/action',
        type: 'history',
        project: call.project,
        incremental: true,
        after: expected[call.project],
      })
      replies[call.project] = (result, status = 200) =>
        page.evaluate(
          ([index, result, status]) => {
            const data = status === 200 ? { result } : { error: 'Read failed' }
            window.calls[index].resolve(Response.json(data, { status }))
          },
          [start + offset, result, status],
        )
    }
    assert.deepEqual(Object.keys(replies).sort(), Object.keys(expected).sort())
    return replies
  }
  t.after(async () => {
    try {
      assert.deepEqual(errors, [])
      assert.equal(await page.evaluate(() => window.calls.length), count)
    } finally {
      await browser.close()
    }
  })
  await nav('Activity')
  return { page, nav, rows, reads, publish }
}

const now = Date.now()
const row = (text, at = now) => ({ id: text.replaceAll(' ', '-'), at, text, kind: 'task', worker: 'ada' })

test('Activity merges only matching histories and keeps duplicate lookup evidence', async (t) => {
  const a = project('Garden'),
    b = project('Bakery')
  const ui = await workspace(t, [a, b])
  if (!ui) return
  const { page, nav, rows, reads, publish } = ui
  const lookup = (p) => {
    const note = { id: 'rule', at: now - 500, revision: 1, decision: true, text: p.name + ' instructions' }
    p.notes = [note]
    return {
      ...row('Lookup receipt', now - 300),
      kind: 'lookup',
      lookup: {
        project: p.id,
        entries: [{ id: note.id, at: note.at, revision: 1, kind: 'decision', truncated: false }],
      },
    }
  }
  const garden = lookup(a),
    bakery = lookup(b)
  await publish([b, a])
  const first = await reads({ Garden: undefined, Bakery: undefined })
  await first.Garden({ cursor: 'g1', events: [garden] })
  await first.Bakery({
    cursor: 'b1',
    events: [...Array.from({ length: 101 }, (_, i) => row('Older ' + i, now - i)), bakery],
  })
  await page.getByText(/Showing 100 of 103 events/).waitFor()
  await nav('Overview')
  await nav('Activity')
  const second = await reads({ Bakery: 'b1', Garden: 'g1' })
  await second.Bakery({ base: 'b1', cursor: 'b2', events: [row('Only new entry', now + 1)] })
  await second.Garden({
    base: 'g1',
    cursor: 'g2',
    events: [garden, null, { ...row('Corrupt row'), id: null }, { ...row('Bad timestamp'), at: 'invalid' }],
  })
  await page.getByText(/Showing 100 of 104 events/).waitFor()
  assert.match(await rows.first().innerText(), /Only new entry/)
  await page.locator('.work input[type=search]').fill('Lookup receipt')
  const receipt = page.getByRole('dialog', { name: 'Brief lookup' })
  await rows.filter({ hasText: 'Garden' }).press('Enter')
  await receipt.getByText('This lookup receipt is unavailable.').waitFor()
  await page.keyboard.press('Escape')
  await rows.filter({ hasText: 'Bakery' }).press('Enter')
  await receipt.getByText('Bakery instructions').waitFor()
  b.events = [bakery, bakery]
  await publish([a, b])
  await receipt.getByText('This lookup receipt is unavailable.').waitFor()
  assert.doesNotMatch(await receipt.innerText(), /Bakery instructions/)
})

test('history rejects late, failed and mismatched reads, resets baselines and prunes removed projects', async (t) => {
  const a = project('Garden')
  const ui = await workspace(t, [a])
  if (!ui) return
  const { page, rows, reads, publish, nav } = ui
  const load = async (after) => (await reads({ Garden: after })).Garden
  const enter = async (after) => {
    await nav('Overview')
    await nav('Activity')
    return load(after)
  }
  const answer = async (read, result, status) => {
    const respond = await read
    await respond(result, status)
  }
  const has = (text) => rows.filter({ hasText: text }).waitFor()
  await answer(load(), { cursor: 'first', events: [row('Original')] })
  await has('Original')
  const late = await enter('first')
  await page.evaluate(() => window.disconnect())
  await page.getByText(/Lost connection to Relay/).waitFor()
  await publish([a])
  await answer(load('first'), { base: 'first', cursor: 'second', events: [row('Fresh')] })
  await has('Fresh')
  await late({ cursor: 'stale', events: [row('Late reset')] })
  await answer(enter('second'), null, 503)
  await page.getByText('Read failed').waitFor()
  assert.equal(await rows.count(), 2)
  await answer(enter('second'), { base: 'foreign', cursor: 'wrong', events: [row('Wrong project')] })
  const recover = await load()
  assert.equal(await rows.count(), 2)
  await recover({ cursor: 'restart', events: [row('Replaced')] })
  await has('Replaced')
  assert.equal(await rows.count(), 1)
  await answer(enter('restart'), { cursor: 'new-store', events: [row('Reset')] })
  await has('Reset')
  assert.equal(await rows.count(), 1)
  await answer(enter('new-store'), { base: 'new-store', cursor: 'renewed', events: [] })
  await answer(enter('renewed'), { base: 'renewed', cursor: 'x'.repeat(257), events: [row('Invalid')] })
  const retry = await load()
  assert.equal(await rows.count(), 1)
  await has('Reset')
  await retry([row('Legacy')])
  await has('Legacy')
  await answer(enter(), { cursor: 'prune', events: [row('Before removal')] })
  await has('Before removal')
  await nav('Overview')
  const other = project('Other')
  await publish([other])
  await page.getByText('Other', { exact: true }).first().waitFor()
  await publish([other, a])
  await nav('Activity')
  const last = await reads({ Garden: undefined, Other: undefined })
  assert.equal(await rows.count(), 0)
  await last.Garden({ cursor: 'clean', events: [row('Clean')] })
  await last.Other([])
  await has('Clean')
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.doesNotMatch(storage, /new-store|Before removal|Late reset|Wrong project/)
  assert.equal(await rows.count(), 1)
})
