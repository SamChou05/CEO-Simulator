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

const draft = {
  goal: 'Update the calendar',
  steps: [
    {
      id: 'view',
      worker: 'builder',
      title: 'Implement calendar',
      files: 'calendar.ts',
      expected: 'Month view',
      context: 'Use UTC',
      review: false,
      deps: [],
      codeDeps: [],
    },
  ],
}

// Use the production scheduler, turn events, SQLite store and action dispatch.
// Only the external thread binding, checkout observation and Codex RPCs are fake.
function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'relay-lead-review-'))
  const file = join(home, 'fixture.sqlite')
  let db = new Store(file),
    app,
    client
  t.after(() => {
    db.close()
    rmSync(home, { recursive: true, force: true })
  })
  const project = makeProject('Calendar', home, 'main')
  project.workers = [
    { id: 'lead', name: 'Ada', role: 'Architect', lead: true, skin: 0, chat: [] },
    { id: 'builder', name: 'Bo', role: 'Developer', skin: 1, chat: [] },
  ]
  db.save(project)
  const turns = []
  function restart() {
    db.close()
    db = new Store(file)
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      turns.push(params)
      return { turn: { id: id() } }
    }
    app = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    app.bind = async (_, w) => {
      if (app.loaded.has(w.codex)) return
      w.codex = w.id
      app.planning.capture(w.codex, {
        thread: { id: w.codex },
        sandbox: {
          type: 'workspaceWrite',
          writableRoots: [],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
      })
      app.loaded.add(w.codex)
    }
    client.emit('ready')
  }
  restart()
  const current = () => app.projects[0]
  async function finish(text) {
    const { threadId } = turns.at(-1)
    const turnId = current().workers.find((w) => w.codex === threadId).run.turn
    const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text }
    client.emit('event', { method: 'item/completed', params: { threadId, turnId, item } })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  return { turns, current, restart, finish, action: (a) => app.action(a), snapshot: () => app.snapshot() }
}

test('a lead proposes one read-only draft, then only the reviewed mission launches across restart', async (t) => {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for lead proposals')
  }
  t.after(() => browser.close())
  const f = fixture(t)
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
    entryPoints: ['src/main.tsx'],
    jsx: 'automatic',
    bundle: true,
    write: false,
    outdir: 'memory',
    loader: { '.woff2': 'empty' },
  })
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 850 } })
  page.setDefaultTimeout(6000)
  const actions = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://relay.invalid/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: f.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const action = request.postDataJSON()
    actions.push(action)
    try {
      const result = await f.action(action)
      await flush()
      return route.fulfill({ json: { result } })
    } catch (err) {
      errors.push(err.message)
      return route.fulfill({ status: 400, json: { error: err.message } })
    }
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (snapshot) => this.onmessage({ data: JSON.stringify(snapshot) })
      }
      close() {}
    }
  })
  const publish = () => page.evaluate((s) => window.publish(s), f.snapshot())
  async function load() {
    await page.goto('https://relay.invalid/')
    const text = (ext) => outputFiles.find((f) => f.path.endsWith(ext)).text
    await page.addStyleTag({ content: text('.css') })
    await page.addScriptTag({ content: text('.js') })
    await page.waitForFunction(() => !!window.publish)
    await publish()
  }
  const modal = page.getByRole('dialog')
  const button = (name, within = modal) => within.getByRole('button', { name, exact: true })
  async function requestPlan(title) {
    const before = f.turns.length
    await button('New task', page).click()
    await modal.getByLabel('Assign to').selectOption('lead')
    await modal.locator('[name=title]').fill(title)
    await modal.getByLabel('Draft a mission for my review').check()
    await button('Request plan').click()
    await modal.waitFor({ state: 'hidden' })
    assert.equal(f.turns.length, before + 1)
    const turn = f.turns.at(-1)
    assert.equal(turn.threadId, 'lead')
    assert.deepEqual(turn.sandboxPolicy, { type: 'readOnly', networkAccess: false })
    assert.equal(turn.approvalPolicy, 'never')
    assert.ok(turn.outputSchema.properties.steps)
    await f.finish(JSON.stringify(draft))
    await publish()
    const issue = f.current().issues.find((i) => !i.closed)
    assert.equal(issue.kind, 'review', issue.reason)
    await button(/^Inbox/, page.getByRole('navigation')).click()
    await page.locator('.decision-row').filter({ hasText: issue.title }).click()
    await modal.getByText(draft.goal, { exact: true }).waitFor()
    assert.equal(f.turns.length, before + 1)
    return { id: issue.proposalId, task: issue.task }
  }
  async function missions() {
    await button('Project tools', page).click()
    await button('Missions').click()
  }

  await load()
  // An unrelated hand-written draft must survive the proposal's edit and launch.
  const manual = 'Keep this unpublished plan'
  const missionGoal = modal.getByLabel('Mission goal')
  await missions()
  await missionGoal.fill(manual)
  await button('Close').click()
  const ref = await requestPlan('Plan month view')
  assert.equal(f.current().tasks.length, 1)
  assert.equal(f.current().missions?.length ?? 0, 0)
  await button('Ada').click()
  const original = modal.locator('details').filter({ hasText: 'Original response' })
  await original.getByText('Original response', { exact: true }).waitFor()
  assert.equal(await original.evaluate((el) => el.open), false)
  assert.equal(await original.getByText(JSON.stringify(draft), { exact: true }).count(), 1)
  await button('Review proposal').click()
  await modal.getByText('Plan month view', { exact: true }).waitFor()
  await button('Edit and launch…').click()
  assert.equal(await missionGoal.inputValue(), draft.goal)
  const stage = modal.getByLabel('Stage goal')
  assert.equal(await stage.inputValue(), draft.steps[0].title)
  const reviewed = 'Implement only the month view'
  await stage.fill(reviewed)
  await modal.getByText('Separate draft', { exact: true }).waitFor()
  await button('Open planning task').click()
  await modal.getByText(draft.steps[0].title, { exact: true }).waitFor()
  await button('Back').click()
  assert.equal(await stage.inputValue(), reviewed)
  assert.equal(f.turns.length, 1)
  await button('Launch mission').click()
  await modal.getByRole('heading', { name: 'Stage updates' }).waitFor()
  const launch = actions.find((a) => a.type === 'launchMission')
  assert.deepEqual(launch.proposal, ref)
  const [mission] = f.current().missions
  assert.equal(mission.proposalEdited, true)
  assert.deepEqual(mission.proposal, ref)
  assert.equal(f.turns.at(-1).threadId, 'builder')
  assert.equal(f.turns.at(-1).input[0].text, reviewed)
  await f.finish('Month view ready')
  await publish()

  f.restart()
  await load()
  await missions()
  await modal.getByText('Edited before launch', { exact: true }).waitFor()
  await button('Open planning task').click()
  await button('Open mission').waitFor()
  assert.equal(await button('Edit and launch…').count(), 0)
  await button('Back').click()
  await button('Plan').click()
  assert.equal(await missionGoal.inputValue(), manual)
  await button('Close').click()
  assert.equal(await f.action({ ...launch, key: id() }), mission.id)
  await assert.rejects(f.action({ ...launch, key: id(), missionId: id() }), /no longer awaiting review/)
  assert.equal(f.current().tasks.length, 2)
  assert.equal(f.turns.length, 2)
  const second = await requestPlan('Plan day view')
  await button('Decline proposal').click()
  await button('Confirm decline').click()
  await modal.waitFor({ state: 'hidden' })
  const declined = f.current().tasks.find((task) => task.id === second.task)
  assert.equal(declined.status, 'cancelled')
  assert.ok(declined.proposal.declinedAt)
  assert.equal(f.current().missions.length, 1)
  assert.equal(f.turns.length, 3)
  assert.deepEqual(errors, [])
})
