// Production app in offline Chromium. The real coordinator is paused on an
// in-memory database. No CLI, repository or external connection is needed.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t, separate = false) {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, dialog, map, all, button, assignment } = app
  await assignment.waitFor()
  p.workers = ['Rio', 'Scout'].map((name, skin) => ({
    id: 'agent-' + skin,
    name,
    skin,
    role: skin ? 'Reviewer' : 'Developer',
    lead: false,
    chat: [],
    ...(skin && separate ? { cwd: '/review-worktree', branch: 'review' } : {}),
  }))
  const publish = (s = relay.snapshot()) => page.evaluate((s) => window.publish(s), s)
  await publish()
  await button('Map').click()
  await all.click()
  const goal = dialog.locator('[name=goal]')
  const owner = dialog.locator('select[name=worker]')
  const launch = button('Launch mission', dialog)
  const review = dialog.getByRole('button', { name: /Stage 2.*Review the result/ })
  async function plan(a = 'Rio', b = 'Scout') {
    await button('Connect from ' + a, map).dragTo(button('Focus ' + b, map))
    await button('Build and review', dialog).click()
    await goal.waitFor()
  }
  return { ...app, goal, owner, launch, plan, review, publish }
}

test('start a two-stage review from a new connection, resume the pair from either side and leave other drafts alone', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, errors, actions, dialog, map, button, click, goal, owner, launch, plan, review, publish } =
    app
  await button('Project tools').click()
  await click('Missions')
  await goal.fill('Existing plan')
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })

  await plan()
  assert.equal(await goal.inputValue(), '')
  assert.ok(await launch.isDisabled())
  const mission = 'Update the checkout form'
  await goal.fill(mission)
  assert.equal(await owner.inputValue(), 'agent-0')
  await click('Swap agents')
  assert.equal(await owner.inputValue(), 'agent-1')
  await click('Swap agents')
  await review.click()
  assert.equal(await owner.inputValue(), 'agent-1')
  assert.equal(await dialog.getByLabel(/Require code from/).isChecked(), false)
  await click('Close')
  await dialog.getByRole('heading', { name: 'New message' }).waitFor()
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  await plan('Scout', 'Rio')
  assert.equal(await goal.inputValue(), mission)
  assert.equal(await owner.inputValue(), 'agent-0')
  assert.ok(await launch.isEnabled())
  assert.deepEqual(actions, [])

  const stale = app.relay.snapshot()
  stale.projects[0].workers[1].accountId = 'different'
  await publish(stale)
  await dialog.getByText(/This pair or its checkout/).waitFor()
  assert.ok(await launch.isDisabled())
  assert.equal(await goal.inputValue(), mission)
  await publish()
  await click('Close')
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  await plan()
  await launch.click()
  await dialog.getByText(/Progress \(1\)/).waitFor()
  assert.deepEqual(actions, ['launchMission'])
  assert.equal(p.tasks.length, 2)
  const build = p.tasks.find((t) => t.worker === 'agent-0')
  const check = p.tasks.find((t) => t.worker === 'agent-1')
  assert.equal(build.title, 'Implement the goal')
  assert.equal(check.title, 'Review the result')
  assert.equal(check.review, true)
  assert.deepEqual(check.deps, [build.id])
  assert.ok(build.context.includes(mission))
  assert.ok(check.context.includes(mission))
  assert.equal(p.messages.length, 0)
  assert.equal(p.completionRules, undefined)
  await click('Close')
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  await map.locator('.team-map-link').click()
  await button('Build and review', map).click()
  assert.equal(await goal.inputValue(), '')
  await click('Close')
  await button('Project tools').click()
  await click('Missions')
  await click('Plan')
  assert.equal(await goal.inputValue(), 'Existing plan')
  assert.deepEqual(errors, [])
})

test('a separate reviewer checkout starts with the code gate and a narrow planner still exposes each stage', async (t) => {
  const app = await setup(t, true)
  if (!app) return
  const { page, errors, actions, dialog, click, goal, owner, launch, plan, review, publish } = app
  await plan()
  await page.setViewportSize({ width: 320, height: 568 })
  await goal.fill('Make the settings panel usable by keyboard')
  await review.tap()
  assert.equal(await owner.inputValue(), 'agent-1')
  const code = dialog.getByLabel(/Require code from/)
  assert.ok(await code.isChecked())
  await code.tap()
  assert.equal(await code.isChecked(), false)
  assert.ok(await dialog.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Swap agents')
  assert.equal(await owner.inputValue(), 'agent-0')
  const moved = app.relay.snapshot()
  moved.projects[0].workers[1].cwd = '/moved'
  await publish(moved)
  await dialog.getByText(/This pair or its checkout/).waitFor()
  assert.ok(await launch.isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('a paired launch opens its Work map on a phone, while edited and hidden composer drafts keep Back', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, desktop, errors, actions, dialog, map, button, click, goal, launch, plan } = app
  await plan()
  await goal.fill('Simplify checkout')
  await launch.click()
  const show = button('Show on Map', dialog)
  await show.waitFor()
  const [mission] = p.missions
  const visit = 'relay:map:v1:' + JSON.stringify([p.id, false, mission.id, mission.at])
  await page.evaluate((key) => {
    sessionStorage.setItem(key, JSON.stringify({ layer: 'Files', worker: 'agent-1', expanded: true }))
  }, visit)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await dialog.locator('.missions').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await show.tap()
  await dialog.waitFor({ state: 'hidden' })
  const work = button('Work', map)
  await work.and(page.locator(':focus')).waitFor()
  assert.equal(await work.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.getByLabel('Mission filter', { exact: true }).inputValue(), mission.id)
  const edge = map.locator('.team-map-link[data-kind=dependency]')
  assert.match(await edge.getAttribute('aria-label'), /Scout is waiting on Rio/)
  assert.deepEqual(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), visit), {
    layer: 'Work',
    expanded: false,
  })

  await page.setViewportSize(desktop)
  await edge.click()
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
  await button('Progress').click()
  await show.press('Enter')
  await work.and(page.locator(':focus')).waitFor()
  assert.equal(await edge.getAttribute('aria-pressed'), 'false')

  for (const tab of ['Message', 'Rule', 'Handoff', 'Templates']) {
    await button('Connect from Rio', map).dragTo(button('Focus Scout', map))
    if (tab !== 'Message') await click(tab)
    const field = dialog.locator(tab === 'Handoff' ? '[name=remaining]' : 'textarea:visible')
    if (tab === 'Templates') await click('Use template')
    else await field.fill('Unsent ' + tab + ' draft')
    const draft = await field.inputValue()
    assert.ok(draft)
    const switched = tab === 'Rule' || tab === 'Handoff'
    if (switched) await click('Message')
    await click('Build and review')
    if (tab === 'Message') {
      await goal.fill('Verify keyboard navigation')
      await launch.click()
    } else await click('Progress (2)')
    await dialog.locator('.ms-picker select').waitFor()
    assert.equal(await show.count(), 0)
    await click('Back')
    if (switched) await click(tab)
    assert.equal(await field.inputValue(), draft)
    await click('Close')
    await dialog.waitFor({ state: 'hidden' })
  }
  assert.deepEqual(actions, ['launchMission', 'launchMission'])
  assert.deepEqual(errors, [])
})

test('Progress resolves the selected project and launch and rejects stale or ambiguous Map targets', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, relay, actions, errors, dialog, map, button, click, publish } = app
  const state = relay.snapshot()
  const [garden] = state.projects
  const at = Date.now()
  garden.tasks = ['agent-0', 'agent-1'].map((worker, i) => ({
    id: 'task-' + i,
    worker,
    title: 'Review checkout',
    status: 'queued',
    deps: [],
    at: at - i,
  }))
  garden.missions = garden.tasks.map((task, i) => ({
    id: 'run-' + i,
    goal: 'Review checkout',
    at: task.at,
    steps: [{ id: 'review', task: task.id }],
  }))
  const studio = { ...structuredClone(garden), id: 'studio', name: 'Studio' }
  state.projects.push(studio)
  await publish(state)
  const filter = page.getByLabel('Mission filter', { exact: true })
  await filter.selectOption('run-0')
  await button('Project tools').click()
  await dialog.getByLabel('Tools for project').selectOption(studio.id)
  await click('Missions')
  const show = button('Show on Map', dialog)
  const selected = dialog.locator('.ms-picker select')
  await selected.selectOption('run-1')
  for (const damage of [
    (p) => (p.activityStale = true),
    (p) => (p.storageHold = { id: 'held', since: 1 }),
    (p) => p.workers.pop(),
    (p) => (p.workers[1].archived = true),
    (p) => p.workers.push(p.workers[1]),
    (p) => p.tasks.pop(),
    (p) => p.tasks.push(p.tasks[1]),
    (p) => p.missions.push(p.missions[1]),
    (p, all) => all.push(p),
  ]) {
    await show.waitFor()
    const changed = structuredClone(state)
    damage(changed.projects[1], changed.projects)
    await publish(changed)
    await show.waitFor({ state: 'hidden' })
    await publish(state)
  }
  // Replacing the launch while Space is held must not activate its successor.
  await show.focus()
  await page.keyboard.down('Space')
  studio.missions[1].at += 5000
  studio.missions[1].goal = 'New launch'
  await publish(state)
  await dialog.locator('.ms-picker select[title="New launch"]').waitFor()
  await page.keyboard.up('Space')
  assert.ok(await dialog.isVisible())
  assert.ok(await show.evaluate((el) => el !== document.activeElement))
  await show.press('Enter')
  await button('Work', map).and(page.locator(':focus')).waitFor()
  assert.equal(
    await page.getByRole('group', { name: 'Missions in Studio' }).getByRole('combobox').inputValue(),
    'run-1',
  )
  assert.equal(await map.locator('.map-card').count(), 1)
  await button('Focus Scout', map).waitFor()
  await page.locator('.project-name').filter({ hasText: 'Garden' }).click()
  assert.equal(await filter.inputValue(), 'run-0')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
