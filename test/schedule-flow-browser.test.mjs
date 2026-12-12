import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relay-schedule-flow-'))
  const store = new Store(join(dir, 'workspace.sqlite'))
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const project = makeProject('Releases', join(dir, 'releases'), 'main')
  const worker = id()
  project.workers.push({
    id: worker,
    name: 'Ada',
    role: 'Developer',
    skin: 0,
    chat: [],
    imported: true,
    codex: worker,
  })
  store.save(project)
  store.save(makeProject('Design', join(dir, 'design'), 'main'))
  const turns = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    assert.equal(method, 'turn/start')
    turns.push(params.threadId)
    return { turn: { id: id() } }
  }
  const app = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false, revision: 'base' }),
  })
  app.bind = async () => {}
  client.emit('ready')
  const saved = () => store.load().find((p) => p.id === project.id)
  return { app, project, worker, turns, saved }
}

// Exercise the actual app bundle, API actions and SQLite state. Keep the event
// stream local, with a real snapshot on load and normal re-fetches after writes.
async function appPage(t, app) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium to test schedule flow')
  }
  t.after(() => browser.close())
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'empty' },
  })
  const output = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
  const page = await browser.newPage({
    offline: true,
    timezoneId: 'UTC',
    viewport: { width: 1366, height: 850 },
  })
  page.setDefaultTimeout(5000)
  const calls = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        fetch('/api/state')
          .then((r) => r.text())
          .then((data) => this.onmessage?.({ data }))
      }
      close() {
        this.onmessage = null
      }
    }
  })
  await page.route('https://relay.invalid/**', async (route) => {
    const path = new URL(route.request().url()).pathname
    if (path === '/')
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script>',
      })
    if (path === '/app.js')
      return route.fulfill({ contentType: 'application/javascript', body: output('.js') })
    if (path === '/app.css') return route.fulfill({ contentType: 'text/css', body: output('.css') })
    if (path === '/api/state') return route.fulfill({ json: app.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const action = route.request().postDataJSON()
    calls.push(action)
    try {
      const result = await app.action(action)
      await flush()
      return route.fulfill({ json: { result } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  t.after(() => assert.deepEqual(errors, []))
  return { page, calls }
}

test('a due review travels through the cross-project Inbox and launches one confirmed mission', async (t) => {
  let now = Date.parse('2030-06-01T08:59:00Z')
  t.mock.method(Date, 'now', () => now)
  const { app, project, worker, turns, saved } = workspace(t)
  const ui = await appPage(t, app)
  if (!ui) return
  const { page, calls } = ui
  await page.clock.setFixedTime(new Date(now))
  await page.goto('https://relay.invalid/')
  const modal = page.getByRole('dialog')
  const button = (name, root = modal) => root.getByRole('button', { name, exact: true })
  const inbox = button(/^Inbox/, page.getByRole('navigation'))
  const badge = inbox.getByRole('img', { name: '1 scheduled review due' })
  async function missions() {
    await button(project.name, page).click()
    await button('Project tools', page).click()
    await button('Missions').click()
  }

  await missions()
  const goal = 'Check release notes'
  await modal.getByLabel('Mission goal').fill(goal)
  await modal.locator('[name=title]').fill('Compare API updates')
  await button('Templates').click()
  await button('Save as template').click()
  await modal.getByLabel('Template name').fill('Release checklist')
  await button('Save template').click()
  await button('Schedule review').click()
  await modal.getByLabel('Repeat', { exact: true }).selectOption('once')
  await modal.getByLabel('Time zone', { exact: true }).selectOption('UTC')
  await modal.getByLabel('First review', { exact: true }).fill('2030-06-01')
  await modal.getByLabel('Time', { exact: true }).fill('09:00')
  await button('Schedule review').click()
  await modal.getByText('Review scheduled.').waitFor()
  const [row] = saved().missionSchedules
  assert.equal(row.rule.frequency, 'once')
  assert.equal(row.next.instant, now + 60_000)
  await button('Back').click()
  await button('Close').click()
  await button('Design', page).click()
  await page.getByRole('heading', { name: 'Design', exact: true }).waitFor()
  assert.equal(await badge.count(), 0)

  // Simulate waking in another project at the due minute, without a server event.
  now = row.next.instant
  await page.clock.setFixedTime(new Date(now))
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await badge.waitFor()
  await inbox.click()
  const review = page.getByRole('article').filter({ hasText: 'Release checklist' })
  await review.getByText(/Releases/).waitFor()
  await button('Review', review).click()
  await modal.getByText('Release checklist', { exact: true }).waitFor()
  await button('Review plan').click()
  const missionGoal = modal.getByLabel('Mission goal')
  assert.equal(await missionGoal.inputValue(), goal)
  await missionGoal.fill('Verify the final release')
  await button('Review launch').click()
  await button('Launch once').waitFor()
  assert.deepEqual(
    calls.map((a) => a.type),
    ['createMissionSchedule', 'reviewMissionSchedule'],
  )
  assert.equal(calls[1].workers[0].id, worker)
  assert.deepEqual(saved().tasks, [])
  assert.deepEqual(turns, [])

  await button('Launch once').click()
  await button('Open mission').click()
  await modal.getByRole('region', { name: 'Mission progress' }).waitFor()
  const [mission] = saved().missions
  assert.deepEqual(mission.schedule, {
    id: row.id,
    revision: row.revision,
    first: row.next.date,
    through: row.next.date,
  })
  assert.equal(mission.goal, 'Verify the final release')
  assert.equal(saved().missionSchedules[0].state, 'completed')

  await page.reload()
  await missions()
  await modal.getByRole('region', { name: 'Mission progress' }).waitFor()
  assert.equal(await modal.getByRole('combobox', { name: 'Mission', exact: true }).inputValue(), mission.id)
  const receipt = modal.locator('[data-schedule-receipt]')
  await receipt.getByText('Covered ' + row.next.date).waitFor()
  await button('Manage schedule', receipt).click()
  await modal.getByRole('button', { name: /Release checklist.*Completed/ }).waitFor()
  await button('Back').click()
  await button('Close').click()
  assert.equal(await badge.count(), 0)
  await inbox.click()
  await page.getByRole('heading', { name: 'Inbox', exact: true }).waitFor()
  assert.equal(await review.count(), 0)
  assert.deepEqual(
    calls.map((a) => a.type),
    ['createMissionSchedule', 'reviewMissionSchedule', 'launchScheduledMission'],
  )
  assert.ok(calls.every((a) => a.project === project.id))
  assert.equal(saved().tasks.length, 1)
  assert.equal(saved().tasks[0].attempts.length, 1)
  assert.equal(saved().missions.length, 1)
  assert.deepEqual(turns, [worker])
})
