import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

function client(effort) {
  return Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: 'shared',
    models: [{ id: 'shared', name: 'Shared', efforts: [effort], defaultEffort: effort }],
    starts: [],
    async rpc(method, params) {
      if (method === 'thread/start') return { thread: { id: id() } }
      if (method === 'turn/start') {
        this.starts.push(params)
        return { turn: { id: id() } }
      }
      return {}
    },
  })
}

test('Office, Map and List thread show confirmed next settings only on the assigned profile', async (t) => {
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
  const project = makeProject('Guide', temporaryRepository(t), 'main')
  project.effort = 'high'
  project.workers = ['Ari', 'Mira'].map((name, skin) => ({
    id: name,
    name,
    role: 'Dev',
    skin,
    chat: [],
    ...(skin && { accountId: 'studio' }),
  }))
  store.save(project)
  const primary = client('high'),
    studio = client('medium')
  const boot = (transport) =>
    new Coordinator(store, transport, undefined, {
      observeCheckout: () => ({ dirty: false, branch: 'main' }),
    })
  const missing = boot(primary)
  await missing.action({ type: 'task', key: id(), project: project.id, worker: 'Mira', title: 'Review docs' })
  await flush()
  const initial = missing.snapshot()
  assert.equal(initial.projects[0].tasks[0].status, 'queued')
  assert.deepEqual(initial.projects[0].workers[1].nextSettings, { effort: 'high' })
  const restored = boot(
    new CodexPool([
      { id: 'default', name: 'Default', client: primary },
      { id: 'studio', name: 'Studio', client: studio },
    ]),
  )
  const output = await workspaceBundle()
  const page = await browser.newPage({ offline: true, viewport: { width: 1370, height: 900 } })
  page.setDefaultTimeout(4000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://relay.invalid/**', (route) => {
    const req = route.request()
    if (req.url() === 'https://relay.invalid/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (req.method() === 'POST' && req.postDataJSON()?.type === 'history')
      return route.fulfill({ json: { result: [] } })
    return route.fulfill({ status: 204 })
  })
  await page.addInitScript(() => {
    localStorage.setItem('relay:view', 'office')
    window.EventSource = class {
      constructor() {
        window.stream = this
      }
      close() {}
    }
  })
  await page.goto('https://relay.invalid/')
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.waitForFunction(() => !!window.stream?.onmessage)
  const show = (s) =>
    page.evaluate(async (s) => {
      if (s) window.stream.onmessage({ data: JSON.stringify(s) })
      else window.stream.onerror()
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    }, s)
  const view = (name) => page.locator('.seg.view').getByRole('button', { name, exact: true }).click()
  const desk = (name) => page.locator('.select-agent[aria-label^="Open ' + name + ' ·"]')
  const hint = (button) => button.locator('.model-hint')
  const unknown = async (button) => {
    await button.waitFor()
    assert.equal(await hint(button).count(), 0)
    assert.doesNotMatch((await button.getAttribute('aria-description')) || '', /Next turn|reasoning/)
    assert.doesNotMatch((await button.getAttribute('title')) || '', /Next turn|reasoning/)
  }
  const mira = desk('Mira'),
    ari = desk('Ari')
  const sprite = (el) => el.locator('canvas').evaluate((canvas) => canvas.toDataURL())
  await show(initial)
  await unknown(mira)
  async function expectMovement(element) {
    const canvas = await element.locator('canvas').elementHandle()
    await page.waitForFunction(
      ([canvas, first]) => canvas.toDataURL() !== first,
      [canvas, await sprite(element)],
    )
  }
  const deskWithoutEffort = await sprite(mira)
  assert.equal(await hint(ari).getAttribute('title'), 'Next turn · shared · high reasoning')
  await show({ ...initial, signedIn: false })
  await unknown(ari)
  await show(initial)
  await view('Map')
  const card = page.getByRole('button', { name: 'Focus Mira', exact: true })
  await unknown(card)
  const cardWithoutEffort = await sprite(card)
  await card.press('Enter')
  const settings = page.locator('.map-inspector .turn-settings')
  assert.match(await settings.innerText(), /Settings unknown/)
  await view('List')
  const row = page.locator('.thread-item').filter({ hasText: 'Mira' })
  assert.doesNotMatch(await row.innerText(), /Next|high reasoning/)
  await row.locator('button').first().click()
  await page.locator('.rd-checkout summary').click()
  const details = page.locator('.rd-checkout .turn-settings')
  assert.match(await details.innerText(), /Settings unknown/)
  const thread = page.locator('.rd-head .rd-symbol').filter({ has: page.locator('canvas') })
  const threadWithoutEffort = await sprite(thread)
  await show(restored.snapshot())
  assert.notEqual(await sprite(thread), threadWithoutEffort)
  assert.match(await details.innerText(), /shared · medium reasoning/)
  await page.keyboard.press('Escape')
  await view('Office')
  assert.equal(await hint(mira).getAttribute('title'), 'Next turn · shared · medium reasoning')
  assert.notEqual(await sprite(mira), deskWithoutEffort)
  await show()
  await unknown(mira)
  assert.equal(await sprite(mira), deskWithoutEffort)
  const online = restored.snapshot()
  for (const patch of [{ online: false }, { signedIn: false }, { models: [] }]) {
    const snapshot = structuredClone(online)
    Object.assign(snapshot.accounts[1], patch)
    await show(snapshot)
    await unknown(mira)
    assert.match(await hint(ari).innerText(), /high/)
  }
  const duplicate = structuredClone(online)
  duplicate.accounts.push(duplicate.accounts[1])
  await show(duplicate)
  await unknown(mira)
  const changed = structuredClone(online)
  changed.accounts[1].models[0].efforts = ['low']
  await show(changed)
  assert.equal(await hint(mira).getAttribute('title'), 'Next turn · shared')
  const held = structuredClone(online)
  held.projects[0].storageHold = { id: 'retry', since: 1 }
  await show(held)
  await unknown(mira)
  await show(initial)
  await unknown(mira)
  const independent = structuredClone(online)
  independent.accounts[0].online = false
  await show(independent)
  await unknown(ari)
  assert.match(await hint(mira).innerText(), /medium/)
  studio.emit('ready')
  await flush()
  assert.equal(primary.starts.length, 0)
  assert.equal(studio.starts.length, 1)
  assert.equal(studio.starts[0].effort, 'medium')
  const active = restored.snapshot()
  active.accounts[1].signedIn = false
  await show(active)
  assert.equal(await hint(mira).getAttribute('title'), 'Current turn · shared · medium reasoning')
  await expectMovement(mira)
  const unnamed = structuredClone(active)
  const liveRun = unnamed.projects[0].workers[1].run
  liveRun.settings = {}
  liveRun.activity = [{ kind: 'file', since: Date.now(), count: 1 }]
  await show(unnamed)
  await unknown(mira)
  await expectMovement(mira)
  await show(active)
  await view('Map')
  await expectMovement(card)
  assert.notEqual(await sprite(card), cardWithoutEffort)
  assert.equal(await hint(card).getAttribute('title'), 'Current turn · shared · medium reasoning')
  // The same selection comes back with live settings, even across other views.
  assert.equal(await card.getAttribute('aria-pressed'), 'true')
  assert.match(await settings.innerText(), /Current turn\s+shared · medium reasoning/)
  await card.press('Enter')
  assert.equal(await card.getAttribute('aria-pressed'), 'false')
  await card.press('Enter')
  assert.match(
    await settings.innerText(),
    /Current turn\s+shared · medium reasoning\s+Next turn\s+Settings unknown/,
  )
  // Codex thread metadata is display-only, scoped to the reported model.
  const running = restored.projects.find((p) => p.id === project.id).workers[1]
  const tier = async (serviceTier, model = 'shared') => {
    restored.onEvent({
      method: 'thread/settings/updated',
      params: { threadId: running.codex, threadSettings: { model, serviceTier } },
    })
    const next = restored.snapshot()
    await show(next)
    return next.projects[0].workers[1].run.settings.speed
  }
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  )
  const original = await sprite(card)
  assert.equal(await tier('fast'), 'fast')
  assert.match(await hint(card).getAttribute('title'), /medium reasoning · Fast$/)
  assert.match(await settings.innerText(), /Current turn\s+shared · medium reasoning · Fast/)
  assert.notEqual(await sprite(card), original)
  assert.equal(running.run.settings.speed, undefined)
  assert.equal(studio.starts[0].serviceTier, undefined)
  assert.equal(await tier('fast', 'different'), undefined)
  assert.equal(await sprite(card), original)
  assert.equal(await tier('priority'), 'fast')
  assert.match(await hint(card).getAttribute('title'), /Fast$/)
  assert.equal(await tier('ultrafast'), 'ultrafast')
  assert.match(await hint(card).getAttribute('title'), /Ultrafast$/)
  assert.equal(await tier('unknown'), undefined)
  assert.equal(await tier('flex'), 'flex')
  assert.match(await hint(card).getAttribute('title'), /Flex$/)
  assert.equal(await tier(null), undefined)
  assert.equal(await sprite(card), original)
  assert.deepEqual(errors, [])
})
