import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { chromium } from 'playwright'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

async function busyProject(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Capacity', '/fixture', 'main')
  seed.workers = ['Ops', 'Ben', 'Cam', 'Dee'].map((id, skin) => ({
    id,
    name: id,
    codex: id,
    skin,
    role: 'Engineer',
    chat: [],
  }))
  db.save(seed)
  const starts = []
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, params) {
      assert.equal(method, 'turn/start')
      starts.push(params.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  const act = async (type, data) => {
    const result = await c.action({ project: p.id, key: id(), type, ...data })
    await flush()
    return result
  }
  const cap = (concurrent) =>
    act('usageLimits', {
      concurrent,
      turns: 0,
      peer: 0,
      expectedRevision: c.snapshot().projects[0].usage.limitRevision,
    })
  await cap(3)
  await act('task', { worker: 'Ops', title: 'Prepare deployment', files: 'ops/' })
  await act('task', { worker: 'Ben', title: 'Review schema', files: 'schema/', review: true })
  const ben = p.workers[1]
  ben.run.output = 'Schema ready'
  await c.finish(p, ben, { id: ben.run.turn, status: 'completed' })
  await flush()
  const review = c.snapshot().projects[0].issues.find((i) => i.kind === 'review')
  const capture = () => ({
    project: structuredClone(p),
    saved: db.load(),
    history: db.history(p),
    starts: [...starts],
  })
  return { c, p, act, cap, starts, review, capture }
}

async function planner(t, c, plan, beforeLaunch) {
  let browser
  try {
    browser = await chromium.launch()
  } catch (e) {
    if (!e.message.includes("Executable doesn't exist")) throw e
    return t.skip('Install Playwright Chromium')
  }
  t.after(() => browser.close())
  const page = await browser.newPage({ offline: true, viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(4500)
  const actions = [],
    errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  const output = await workspaceBundle({ production: true })
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (url.hostname !== 'relay.invalid') return route.abort()
    if (url.pathname === '/')
      return route.fulfill({ contentType: 'text/html', body: '<!doctype html><div id="root"></div>' })
    if (url.pathname === '/api/state') return route.fulfill({ json: c.snapshot() })
    if (url.pathname === '/api/action') {
      const a = route.request().postDataJSON()
      actions.push(a)
      if (a.type !== 'launchMission') return route.abort()
      await beforeLaunch()
      const result = await c.action(a)
      await flush()
      return route.fulfill({ json: { result } })
    }
    return route.abort()
  })
  await page.goto('https://relay.invalid/')
  await page.evaluate(
    ([state, plan]) => {
      localStorage.setItem('relay:missions:draft:' + state.projects[0].id, JSON.stringify(plan))
      window.EventSource = class {
        set onmessage(fn) {
          window.publish = (s) => fn({ data: JSON.stringify(s) })
          window.publish(state)
        }
        close() {}
      }
    },
    [c.snapshot(), plan],
  )
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  const refresh = () => page.evaluate((s) => window.publish(s), c.snapshot())
  return { page, refresh, actions, errors }
}

test('What if tracks review release by stage, then explains a tighter project cap at launch', async (t) => {
  const { c, p, act, cap, starts, review, capture } = await busyProject(t)
  const steps = ['Ben', 'Cam', 'Dee'].map((worker) => ({
    id: worker,
    worker,
    title: 'Build ' + worker,
    files: 'src/' + worker,
    context: '',
    expected: '',
    review: false,
    deps: [],
    codeDeps: [],
  }))
  const plan = { missionId: 'capacity', goal: 'Launch modules', steps, turnLimit: 3 }
  const initial = capture()
  assert.deepEqual(starts, ['Ops', 'Ben'])

  // A second operator lowers the cap after the click but before the launch commits.
  const app = await planner(t, c, plan, () => cap(2))
  if (!app) return
  const { page, refresh, actions, errors } = app
  const button = (name) => page.getByRole('button', { name, exact: true })
  await (await workspaceLink(page, 'Missions')).and(page.getByTitle('Missions in Capacity')).click()
  await button('Launch preview').click()
  const forecast = page.getByRole('region', { name: 'First turn estimate' })
  const trial = forecast.getByLabel('Try a concurrent turn cap')
  const reasons = () => forecast.locator('.ms-forecast-reason b').allInnerTexts()
  const possible = () => forecast.locator('[data-state="possible"] .ms-forecast-owner').allInnerTexts()
  const local = () =>
    page.evaluate(
      (project) => [
        localStorage.getItem('relay:missions:draft:' + project),
        localStorage.getItem('relay:prefs'),
      ],
      p.id,
    )
  await forecast.getByText('2 of 3 could start').waitFor()
  const stored = await local()
  assert.deepEqual(await possible(), ['Cam', 'Dee'])
  assert.deepEqual(await reasons(), ['Review pending', 'Could start', 'Could start'])
  await trial.fill('2')
  await trial.press('Enter')
  await forecast.getByText(/Trial · 1 of 3 could start · Current estimate 2/).waitFor()
  assert.deepEqual(await reasons(), ['Review pending', 'Could start', 'Needs a free slot'])
  assert.deepEqual(actions, [])
  assert.deepEqual(capture(), initial)
  assert.deepEqual(await local(), stored)

  // Same headline count, different idle owners. Neither forecast reserves a slot.
  await act('resolve', { id: review.id, answer: 'Accept result', reviewChanges: review.reviewChanges })
  const released = capture()
  await refresh()
  await forecast.getByRole('listitem').first().getByText('Could start', { exact: true }).waitFor()
  assert.equal(await trial.inputValue(), '2')
  assert.deepEqual(await reasons(), ['Could start', 'Needs a free slot', 'Needs a free slot'])
  const twoSlots = await possible()
  assert.deepEqual(twoSlots, ['Ben'])
  await forecast.getByRole('button', { name: 'Reset' }).click()
  assert.deepEqual(await possible(), ['Ben', 'Cam'])
  assert.deepEqual(await reasons(), ['Could start', 'Could start', 'Needs a free slot'])
  assert.deepEqual(capture(), released)
  assert.deepEqual(await local(), stored)
  assert.deepEqual(actions, [])

  await button('Launch mission').click()
  const updates = page.getByRole('complementary', { name: 'Stage updates' })
  await updates.waitFor()
  assert.deepEqual(
    actions.map((a) => a.type),
    ['launchMission'],
  )
  assert.deepEqual(starts.slice(initial.starts.length), twoSlots)
  const charged = () => c.snapshot().projects[0].usage.missions.find((m) => m.id === plan.missionId).total
  for (const worker of ['Cam', 'Dee']) {
    const row = updates.locator('.ms-update').filter({ hasText: 'Build ' + worker })
    await row.getByText('Waiting for a project turn slot to open.', { exact: true }).waitFor()
    assert.ok(await row.getByRole('button', { name: 'Usage & limits' }).isVisible())
  }
  assert.equal(charged(), 1)
  // Replaying the exact browser request cannot charge a second start.
  const launched = capture()
  await c.action(actions[0])
  await flush()
  assert.deepEqual(capture(), launched)
  await cap(4)
  c.pump(p)
  await flush()
  assert.deepEqual(starts, ['Ops', 'Ben', 'Ben', 'Cam', 'Dee'])
  assert.equal(charged(), 3)
  const tasks = p.tasks.filter((t) => t.mission === plan.missionId)
  assert.equal(tasks.length, 3)
  assert.ok(tasks.every((task) => task.status === 'working' && task.attempts.length === 1))
  assert.deepEqual(errors, [])
})
