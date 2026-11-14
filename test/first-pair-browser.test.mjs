// Offline production app with a paused SQLite coordinator. No files or provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { page, assignment, expected, shortcut, click, button, form, dialog, map, p } = app
  const text = 'Update the reset form\nPreserve existing redirects.\nTest keyboard submission.'
  await assignment.fill(text)
  await button('Add expected result').click()
  await expected.fill('Show a clear validation error.')
  await form.getByRole('checkbox', { name: 'Review result' }).check()
  await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
  await shortcut.click()
  await click('Create 3 agents')
  await click('Review rule')
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  await click('Open Map')
  await dialog.waitFor({ state: 'hidden' })
  const pair = page
    .locator('.first-recovery')
    .getByRole('button', { name: /Use draft · Build and review.*Rio.*Scout/ })
  const field = (name) => dialog.locator('[name=' + name + ']')
  const goal = field('goal')
  const owner = field('worker')
  const launch = button('Launch mission', dialog)
  await pair.waitFor()
  await map.locator('.team-map-link').waitFor()
  const [rule] = p.completionRules
  return { ...app, text, rule, pair, field, goal, owner, launch }
}

test('carry a first prompt to the two connected agents, preserving an independent pair draft and stage edits', async (t) => {
  const app = await setup(t)
  if (!app) return
  const {
    page,
    dialog,
    assignment,
    p,
    text,
    rule,
    map,
    button,
    click,
    errors,
    pair,
    goal,
    owner,
    launch,
    field,
    actions,
  } = app
  await map.locator('.team-map-link').click()
  await button('Build and review', map).click()
  await goal.fill('Ordinary pair draft')
  await click('Close')
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Collapse first draft').tap()
  assert.equal(await assignment.isVisible(), false)
  assert.ok((await page.locator('.first-recovery').boundingBox()).height <= 48)
  const expand = button('Expand first draft')
  await expand.press('Enter')
  assert.equal(await assignment.inputValue(), text)
  await pair.tap()
  assert.equal(await goal.inputValue(), 'Update the reset form')
  assert.equal(await owner.inputValue(), rule.from)
  assert.equal(await field('context').inputValue(), 'Preserve existing redirects.\nTest keyboard submission.')
  assert.equal(await field('expected').inputValue(), 'Show a clear validation error.')
  await goal.fill('Update and verify the reset form')
  await click('Close')
  assert.equal(await assignment.inputValue(), text)
  const persisted = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.doesNotMatch(
    persisted,
    /Preserve existing redirects|Update and verify the reset form|Show a clear validation error/,
  )
  await page.setViewportSize(app.desktop)
  await button('Build and review', map).click()
  assert.equal(await goal.inputValue(), 'Ordinary pair draft')
  await click('Close')
  await pair.click()
  assert.equal(await goal.inputValue(), 'Update and verify the reset form')
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  await launch.click()
  await button('Show on Map', dialog).waitFor()
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await assignment.count(), 0)
  assert.equal(p.tasks.length, 2)
  const built = p.tasks.find((item) => item.worker === rule.from)
  assert.ok(built.review)
  assert.match(built.context, /Update and verify the reset form[\s\S]*Preserve existing redirects/)
  assert.equal(built.expected, 'Show a clear validation error.')
  const check = p.tasks.find((item) => item.worker === rule.to)
  assert.deepEqual(check.deps, [built.id])
  assert.ok(check.review)
  assert.deepEqual(errors, [])
})

test('do not guess between two active connections or offer another assignment during a delayed launch', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, assignment, relay, p, rule, pair, launch, click, button, control, actions, errors } =
    app
  const publish = (snapshot = relay.snapshot()) => page.evaluate((s) => window.publish(s), snapshot)
  const ambiguous = structuredClone(relay.snapshot())
  ambiguous.projects[0].completionRules.push({ ...rule, id: 'reverse', from: rule.to, to: rule.from })
  await publish(ambiguous)
  await pair.waitFor({ state: 'hidden' })
  await publish()
  await pair.click()
  control.delay = Promise.withResolvers()
  control.started = Promise.withResolvers()
  await launch.click()
  await dialog.getByText('Launching…', { exact: true }).waitFor()
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await assignment.isEditable(), false)
  assert.equal(await button('Use in new task').count(), 0)
  assert.equal(await pair.count(), 0)
  control.delay.resolve()
  await assignment.waitFor({ state: 'hidden' })
  assert.equal(p.tasks.length, 2)
  assert.equal(actions.filter((type) => type === 'launchMission').length, 1)
  assert.deepEqual(errors, [])
})

test('check the original paired launch after a lost response, including after closing the editor', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, assignment, p, requests, pair, launch, click, button, control, errors } = app
  await pair.click()
  control.disconnected = control.lose = true
  await launch.click()
  const retry = button('Retry same launch', dialog)
  await retry.waitFor()
  assert.equal(p.tasks.length, 2)
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await assignment.isEditable(), false)
  assert.equal(await button('Use in new task').count(), 0)
  assert.equal(await pair.count(), 0)
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Check launch').tap()
  assert.equal(requests.length, 1)
  control.disconnected = false
  await retry.tap()
  await button('Show on Map', dialog).waitFor()
  await click('Close')
  await assignment.waitFor({ state: 'hidden' })
  assert.equal(p.tasks.length, 2)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].missionId, requests[1].missionId)
  assert.deepEqual(errors, [])
})

test('an exact mission snapshot clears a first prompt even when the reply never reached the closed editor', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, assignment, p, relay, requests, pair, launch, click, button, control, errors } = app
  await pair.click()
  control.disconnected = control.lose = true
  control.delay = Promise.withResolvers()
  control.started = Promise.withResolvers()
  await launch.click()
  await dialog.getByText('Launching…', { exact: true }).waitFor()
  await click('Close')
  control.delay.resolve()
  const check = button('Check launch')
  await check.waitFor()
  const unrelated = structuredClone(relay.snapshot())
  unrelated.projects[0].missions[0].id = 'unrelated'
  await page.evaluate((s) => window.publish(s), unrelated)
  await check.waitFor()
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  await assignment.waitFor({ state: 'hidden' })
  assert.equal(await check.count(), 0)
  assert.equal(p.tasks.length, 2)
  assert.equal(requests.length, 1)
  assert.deepEqual(errors, [])
})
