// Offline production UI with a paused coordinator and in-memory SQLite.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

const goal = 'Fix the checkout failure.\nPreserve the existing API.'
const criteria = 'Include the regression test and its result.'
const mode = (page) => page.getByRole('combobox', { name: 'Assignment mode', exact: true })

test('one prompt queues a builder and reviewer from the composer with no permanent connection', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, p, actions, errors, dialog, button, form } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await assignment.waitFor()
  await page.evaluate(() => document.fonts.ready)
  assert.equal(await mode(page).inputValue(), 'solo')
  await assignment.fill(goal)
  await mode(page).selectOption('pair')
  assert.equal(await assignment.inputValue(), goal)
  assert.equal(await form.getByRole('checkbox', { name: 'Review result' }).count(), 0)
  await form.getByText(/Rio \+ Scout · shared checkout/).waitFor()
  const queue = button('Queue pair', form)
  for (const control of [mode(page), queue]) {
    assert.ok(
      await control.evaluate((el) => {
        const r = el.getBoundingClientRect()
        return (
          r.x >= 0 &&
          r.right <= innerWidth &&
          el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
        )
      }),
    )
  }
  assert.deepEqual(actions, [])
  await queue.tap()
  await dialog.getByRole('textbox', { name: 'Message Rio', exact: true }).waitFor()
  assert.deepEqual(actions, ['startFirstTask'])
  assert.deepEqual(
    p.workers.map((w) => w.name),
    ['Rio', 'Scout'],
  )
  assert.equal(p.completionRules?.length ?? 0, 0)
  assert.equal(p.missions.length, 1)
  assert.equal(p.missions[0].goal, goal)
  assert.equal(p.tasks.length, 2)
  const [build, review] = p.tasks
  assert.equal(build.review, false)
  assert.equal(review.review, true)
  assert.deepEqual(review.deps, [build.id])
  assert.deepEqual(errors, [])
})

test('switch modes, review changed settings and keep the lead draft after a rejected request', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, expected, p, relay, actions, errors, button, dialog, form } = app
  await assignment.fill(goal)
  const check = form.getByRole('checkbox', { name: 'Review result' })
  await check.check()
  await expected.fill(criteria)
  await mode(page).selectOption('pair')
  assert.equal(await mode(page).inputValue(), 'pair')
  await mode(page).selectOption('solo')
  assert.ok(await check.isChecked())
  await mode(page).selectOption('lead')
  await button('List').click()
  assert.equal(await mode(page).inputValue(), 'lead')
  assert.equal(await expected.inputValue(), criteria)
  p.model = 'alpha'
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  const adopt = button('Use current settings')
  await adopt.waitFor()
  assert.ok(await button('Queue plan').isDisabled())
  await expected.press('ControlOrMeta+Enter')
  assert.deepEqual(actions, [])
  await adopt.click()
  assert.equal(await mode(page).inputValue(), 'lead')
  const requests = []
  await page.route('**/api/action', (route) => {
    const a = route.request().postDataJSON()
    requests.push(a)
    if (requests.length === 1) return route.fulfill({ status: 400, json: { error: 'Check the request.' } })
    return route.fallback()
  })
  await assignment.press('ControlOrMeta+Enter')
  await form.getByText('Check the request.').waitFor()
  assert.equal(await mode(page).inputValue(), 'lead')
  assert.equal(await expected.inputValue(), criteria)
  await button('Queue plan').click()
  await dialog.getByRole('textbox', { name: 'Message Luna', exact: true }).waitFor()
  assert.equal(requests.length, 2)
  assert.notEqual(requests[0].key, requests[1].key)
  for (const a of requests) {
    assert.equal(a.mode, 'lead')
    assert.equal(a.expected, criteria)
    assert.equal(a.expectedDefaults.model, 'alpha')
    assert.equal(Object.hasOwn(a, 'review'), false)
  }
  assert.deepEqual(actions, ['startFirstTask'])
  assert.equal(p.workers.length, 1)
  assert.equal(p.workers[0].lead, true)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].planOnly, true)
  assert.equal(p.tasks[0].review, true)
  assert.deepEqual(errors, [])
})

test('an uncertain pair assignment keeps the exact mode, goal, criteria and key after reload', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, assignment, expected, p, actions, errors, button, dialog } = app
  await mode(page).selectOption('pair')
  await assignment.fill('x'.repeat(4001))
  assert.ok(await button('Queue pair').isDisabled())
  await assignment.press('ControlOrMeta+Enter')
  assert.deepEqual(actions, [])
  await assignment.fill(goal)
  await button('Add expected result').click()
  await expected.fill(criteria)
  const requests = []
  await page.route('**/api/action', (route) => {
    requests.push(route.request().postDataJSON())
    return requests.length === 1 ? route.abort('connectionreset') : route.fallback()
  })
  await button('Queue pair').click()
  const retry = button('Retry')
  await retry.waitFor()
  assert.equal(await mode(page).inputValue(), 'pair')
  assert.ok(await mode(page).isDisabled())
  assert.equal(await assignment.isEditable(), false)
  await app.reload()
  await retry.waitFor()
  assert.equal(requests.length, 1)
  assert.equal(await mode(page).inputValue(), 'pair')
  assert.ok(await mode(page).isDisabled())
  assert.equal(await assignment.inputValue(), goal)
  assert.equal(await expected.inputValue(), criteria)
  await retry.click()
  await dialog.getByRole('textbox', { name: 'Message Rio', exact: true }).waitFor()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(p.tasks[0].id, requests[0].key)
  assert.equal(p.tasks[0].expected, criteria)
  assert.ok(p.tasks[1].expected.includes(criteria))
  const slot = 'relay:first-task:' + JSON.stringify([p.id, p.cwd])
  assert.equal(await page.evaluate((key) => sessionStorage.getItem(key), slot), null)
  assert.deepEqual(actions, ['startFirstTask'])
  assert.deepEqual(errors, [])
})

test('turn guidance explains extra work and leaves the launch decision to the developer', async (t) => {
  const app = await start(t)
  if (!app) return
  const { form, page, assignment, p, relay, actions, errors } = app
  p.usage = { ...p.usage, limits: { turns: 3, peer: 0, concurrent: 0 } }
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  await assignment.fill('Build a small filter. Then review it independently.')
  await form.getByRole('button', { name: 'More actions' }).click()
  const cost = form.locator('.mode-advice')
  await cost.getByText('1 initial turn · Compare modes').click()
  await cost.getByText(/adds a separate reviewer/).waitFor()
  await cost.getByText(/3 available turns/).waitFor()
  assert.equal(await mode(page).inputValue(), 'solo')
  await mode(page).selectOption('pair')
  await cost.getByText('2 initial turns · Compare modes').waitFor()
  await assignment.fill('Propose a plan before starting work.')
  await cost.getByText(/agree on the steps/).waitFor()
  assert.equal(await mode(page).inputValue(), 'pair')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
