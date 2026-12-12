import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

const suggestion = {
  stage: 'audit',
  name: 'Lina',
  role: 'Accessibility specialist',
  instructions: 'Use the internal accessibility playbook.',
  reason: 'The implementation needs independent keyboard review.',
}
const implementation = {
  id: 'form',
  worker: 'builder',
  title: 'Build the login form',
  files: 'Login.tsx',
  context: 'Use the design system',
  expected: 'A working form',
  review: false,
  deps: [],
  codeDeps: [],
}
const audit = {
  id: 'audit',
  worker: 'builder',
  title: 'Check keyboard navigation',
  files: 'Login.test.tsx',
  context: 'Cover validation errors',
  expected: 'A keyboard test report',
  review: true,
  deps: ['form'],
  codeDeps: [],
}
const draft = { goal: 'Ship keyboard access', steps: [implementation, audit], specialist: suggestion }

// Use the production planning guard, proposal parser, scheduler and SQLite
// writes. No filesystem checkout, CLI process or provider connection.
function team(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Login', '/fixture', 'main')
  project.workers = [
    { id: 'lead', name: 'Ada', role: 'Architect', lead: true, skin: 0, chat: [] },
    { id: 'builder', name: 'Bo', role: 'Developer', skin: 1, chat: [] },
    { id: 'tester', name: 'Kay', role: 'Tester', skin: 2, chat: [] },
  ]
  store.save(project)
  const turns = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    rpc: async (method, params) => {
      if (method !== 'turn/start') return {}
      turns.push(params)
      return { turn: { id: id() } }
    },
  })
  const app = new Coordinator(store, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  app.bind = async (_, w) => {
    if (app.loaded.has(w.codex)) return
    w.codex = w.id
    app.planning.capture(w.id, {
      thread: { id: w.id },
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
    app.loaded.add(w.id)
  }
  client.emit('ready')
  async function finish(threadId, text) {
    const turnId = app.projects[0].workers.find((w) => w.id === threadId).run.turn
    const item = { id: id(), type: 'agentMessage', phase: 'final_answer', text }
    client.emit('event', { method: 'item/completed', params: { threadId, turnId, item } })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  return { app, turns, finish, saved: () => store.load()[0] }
}

test('a lead suggests a specialist and the developer substitutes an existing tester before explicit launch', (t) =>
  trial(t, false))

test('a lost specialist creation receipt survives retry and reload without assigning work before launch', (t) =>
  trial(t, true))

async function trial(t, create) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (error) {
    if (!error.message.includes("Executable doesn't exist")) throw error
    return t.skip('Install Playwright Chromium for the specialist trial')
  }
  t.after(() => browser.close())
  const { app, turns, finish, saved } = team(t)
  const output = await workspaceBundle()
  const page = await browser.newPage({ offline: true, viewport: { width: 1366, height: 900 } })
  page.setDefaultTimeout(5000)
  const receipts = []
  const errors = [],
    actions = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('https://relay.invalid/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    if (path === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (path === '/api/state') return route.fulfill({ json: app.snapshot() })
    if (path !== '/api/action') return route.fulfill({ status: 204 })
    const a = request.postDataJSON()
    actions.push(a)
    try {
      if (
        !['task', 'launchMission', 'history'].includes(a.type) &&
        !(create && a.type === 'worker' && a.isolated === false)
      )
        throw Error('Unexpected action ' + a.type)
      const result = await app.action(a)
      await flush()
      // Drop the response after the real transaction commits. Delay roster
      // updates until reload so the second click exercises durable replay.
      if (a.type === 'worker') {
        receipts.push(result)
        return route.abort('failed')
      }
      return route.fulfill({ json: { result } })
    } catch (error) {
      errors.push(error.message)
      return route.fulfill({ status: 400, json: { error: error.message } })
    }
  })
  await page.addInitScript(() => {
    window.EventSource = class {
      constructor() {
        window.publish = (s) => this.onmessage({ data: JSON.stringify(s) })
      }
      close() {}
    }
  })
  const publish = () => page.evaluate((s) => window.publish(s), app.snapshot())
  async function load() {
    await page.goto('https://relay.invalid/')
    await page.addStyleTag({ content: output('.css') })
    await page.addScriptTag({ content: output('.js') })
    await page.waitForFunction(() => !!window.publish)
    await publish()
  }
  await load()
  const modal = page.getByRole('dialog')
  const button = (name, root = modal) => root.getByRole('button', { name, exact: true })
  await button('New task', page).click()
  await modal.getByLabel('Assign to').selectOption('lead')
  await modal.locator('[name=title]').fill('Plan a keyboard accessible login')
  await modal.getByLabel('Draft a mission for my review').check()
  await button('Request plan').click()
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(turns[0].sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.equal(turns[0].approvalPolicy, 'never')
  assert.ok(turns[0].outputSchema.properties.specialist)
  await finish('lead', JSON.stringify(draft))
  await publish()
  const originalTeam = saved().workers
  const [planning] = saved().tasks
  assert.deepEqual(planning.proposal.specialist, suggestion)
  const issue = saved().issues.find((i) => i.proposalId === planning.proposal.id)
  assert.equal(issue.kind, 'review')
  async function review() {
    await button(/^Inbox/, page.getByRole('navigation')).click()
    await page.locator('.decision-row').filter({ hasText: issue.title }).click()
    await modal
      .locator('summary')
      .filter({ hasText: /Optional specialist.*Stage 2.*Lina/ })
      .click()
    await modal.getByText(suggestion.reason, { exact: true }).waitFor()
    await button('Edit and launch…').click()
  }
  await review()
  const title = modal.getByLabel('Stage goal')
  const revised = 'Build a keyboard accessible login'
  await title.fill(revised)
  const panel = modal.getByRole('region', { name: 'Suggested specialist' })
  await button('Review specialist', panel).click()
  await panel.getByText(audit.files, { exact: true }).waitFor()
  await panel.getByText(audit.expected, { exact: true }).waitFor()
  assert.equal(await panel.getByLabel('Custom instructions').inputValue(), suggestion.instructions)
  const slot = 'relay:missions:proposal:' + JSON.stringify([saved().id, planning.id, planning.proposal.id])
  const readDraft = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), slot)
  let owner = 'tester'
  if (create) {
    const ref = { task: planning.id, proposal: planning.proposal.id, stage: audit.id }
    const name = 'Lina reviewed'
    const instructions = 'Report keyboard focus regressions.'
    await panel.getByLabel('Agent name').fill(name)
    await panel.getByLabel('Custom instructions').fill(instructions)
    await panel.getByLabel('Checkout').selectOption('shared')
    const before = await readDraft()
    assert.deepEqual(before.steps, [{ ...implementation, title: revised }, audit])
    for (let attempt = 1; attempt <= 2; attempt++) {
      await button('Create and select', panel).click()
      await panel
        .getByRole('alert')
        .filter({ hasText: /Creation wasn’t confirmed/ })
        .waitFor()
      assert.deepEqual(errors, [])
      assert.equal(receipts.length, attempt)
      assert.equal(saved().workers.length, 4)
      assert.deepEqual(saved().tasks, [planning])
      assert.deepEqual(await readDraft(), before)
    }
    owner = receipts[0]
    assert.equal(receipts[1], owner)
    const requests = actions.filter((a) => a.type === 'worker')
    assert.deepEqual(requests[0], requests[1])
    assert.deepEqual(requests[0].specialistFor, ref)
    assert.ok(!requests[0].lead)
    const worker = saved().workers.find((w) => w.id === owner)
    assert.deepEqual(worker.specialistFor, ref)
    assert.equal(worker.name, name)
    assert.equal(worker.instructions, instructions)
    assert.equal(worker.role, suggestion.role)
    assert.equal(worker.receiveDelegation, false)
    assert.ok(!worker.lead && !worker.run && !worker.codex)
    assert.deepEqual(
      saved()
        .workers.filter((w) => w.lead)
        .map((w) => w.id),
      ['lead'],
    )
    await load()
    await review()
    await button('Review specialist', panel).click()
    await panel.getByText(/Already created · Lina reviewed/).waitFor()
    assert.equal(await button('Create and select', panel).count(), 0)
    assert.deepEqual(await readDraft(), before)
  } else {
    await button('Choose existing', panel).click()
    await panel.getByLabel('Existing agent').selectOption('tester')
  }
  await button('Use in draft', panel).click()
  assert.equal(await title.inputValue(), audit.title)
  assert.equal(await modal.locator('[name=worker]').inputValue(), owner)
  await publish()
  const copy = await readDraft()
  const reviewed = [
    { ...implementation, title: revised },
    { ...audit, worker: owner },
  ]
  assert.deepEqual(copy.steps, reviewed)
  assert.ok(!Object.hasOwn(copy, 'specialist'))
  assert.deepEqual(saved().tasks, [planning])
  assert.deepEqual(
    saved().workers.filter((w) => !create || w.id !== owner),
    originalTeam,
  )
  assert.equal(saved().issues.find((i) => i.id === issue.id).closed, undefined)
  assert.equal(saved().missions?.length ?? 0, 0)
  assert.deepEqual(
    turns.map((t) => t.threadId),
    ['lead'],
  )
  assert.deepEqual(
    actions.filter((a) => a.type !== 'history').map((a) => a.type),
    create ? ['task', 'worker', 'worker'] : ['task'],
  )
  await button('Launch mission').click()
  await modal.getByRole('heading', { name: 'Stage updates' }).waitFor()
  const launches = actions.filter((a) => a.type === 'launchMission')
  assert.equal(launches.length, 1)
  const [launch] = launches
  assert.deepEqual(launch.proposal, { task: planning.id, id: planning.proposal.id })
  assert.equal(launch.missionId, copy.missionId)
  assert.deepEqual(launch.steps, reviewed)
  assert.ok(!Object.hasOwn(launch, 'specialist'))
  const [mission] = saved().missions
  assert.equal(mission.proposalEdited, true)
  const assigned = () => saved().tasks.find((t) => t.id === mission.steps[1].task)
  assert.equal(assigned().worker, owner)
  assert.equal(assigned().status, 'waiting')
  assert.deepEqual(
    turns.map((t) => t.threadId),
    ['lead', 'builder'],
  )
  await finish('builder', 'Login form implemented.')
  assert.deepEqual(
    turns.map((t) => t.threadId),
    ['lead', 'builder', owner],
  )
  assert.equal(turns[2].input[0].text, audit.title)
  assert.ok(!JSON.stringify(turns[2].input).includes(suggestion.instructions))
  await finish(owner, 'Keyboard tests passed.')
  assert.ok(saved().issues.some((i) => !i.closed && i.kind === 'review' && i.task === assigned().id))
  assert.equal(saved().workers.length, create ? 4 : 3)
  assert.deepEqual(saved().tasks.find((t) => t.id === planning.id).proposal.steps, draft.steps)
  assert.deepEqual(errors, [])
}
