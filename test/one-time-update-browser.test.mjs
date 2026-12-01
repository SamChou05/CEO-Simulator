// An offline Chromium run against paused, in-memory SQLite. Only the worker
// result is simulated. The task, settings and receipt are coordinator writes.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function fixture(t) {
  const app = await start(t)
  if (!app) return
  const { page, p, assignment, button, relay, dialog } = app
  await assignment.fill('Audit the checkout form')
  p.workers = ['Rio', 'Scout', 'Scout'].map((name, skin) => ({
    id: 'agent-' + skin,
    name,
    skin,
    role: skin ? 'Reviewer' : 'Engineer',
    chat: [],
  }))
  p.completionRules = [
    {
      id: 'standing',
      from: 'agent-0',
      to: 'agent-1',
      fromAccount: 'default',
      toAccount: 'default',
      note: 'Use the project rule',
      defer: true,
      includeResult: false,
    },
  ]
  const publish = (s = relay.snapshot()) => page.evaluate((s) => window.publish(s), s)
  await publish()
  await button('Use in new task').click()
  const updates = dialog.locator('.task-updates')
  const summary = updates.locator('summary')
  await summary.click()
  const mode = updates.getByRole('combobox', { name: 'Completion updates', exact: true })
  const recipient = updates.getByRole('combobox', { name: /Notify agent/ })
  const assign = button('Assign task', dialog)
  async function quick(title) {
    await page.keyboard.press('ControlOrMeta+k')
    await page.getByRole('combobox', { name: 'Search workspace' }).fill(title)
    await page
      .getByRole('option', { name: new RegExp(title) })
      .first()
      .click()
    await dialog.locator('h2').waitFor()
  }
  return { ...app, publish, quick, updates, summary, mode, recipient, assign }
}

test('one assignment replaces a standing route and shares the approved report with the reviewed namesake only', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const {
    page,
    p,
    relay,
    dialog,
    actions,
    requests,
    errors,
    map,
    button,
    click,
    quick,
    publish,
    updates,
    summary,
    mode,
    recipient,
    assign,
  } = app
  await mode.selectOption('once')
  assert.ok(await assign.isDisabled())
  await recipient.selectOption('agent-2')
  const note = updates.getByLabel('Note to recipient (optional)')
  const report = updates.getByLabel(/Include the final report/)
  assert.equal(await report.isChecked(), false)
  assert.equal(await updates.getByLabel('Delivery').inputValue(), 'next')
  await note.fill('Review only the validation logic.')
  await report.check()
  await dialog.locator('input[name=review]').check()
  assert.ok(await assign.isEnabled())
  assert.match(await summary.innerText(), /One-time update.*Scout/)
  const changed = relay.snapshot()
  changed.projects[0].workers[2].accountId = 'different'
  await publish(changed)
  await updates.getByText(/An agent or account changed/).waitFor()
  assert.ok(await assign.isDisabled())
  assert.equal(await recipient.inputValue(), '')
  assert.equal(await note.inputValue(), 'Review only the validation logic.')
  await publish()
  assert.ok(await assign.isDisabled())
  await recipient.selectOption('agent-2')
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await updates.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await summary.tap()
  await assign.tap()
  await dialog.waitFor({ state: 'hidden' })
  const [task] = p.tasks
  assert.deepEqual(actions, ['task'])
  assert.equal(task.completionUpdate.mode, 'once')
  assert.equal(task.completionUpdate.to, 'agent-2')
  assert.equal(requests[0].completionUpdate.endpoints[1][3], 'default')
  assert.equal(p.messages.length, 0)
  await page.setViewportSize(app.desktop)
  await quick(task.title)
  await dialog.getByText(/One-time update.*Scout/).waitFor()
  await dialog.getByText('Review only the validation logic.').waitFor()
  await click('Reuse task')
  await summary.click()
  assert.equal(await mode.inputValue(), 'rules')
  assert.equal(await note.count(), 0)
  await click('Close')
  task.status = 'working'
  relay.complete(p, p.workers[0], task, 'Found a missing label')
  assert.equal(task.status, 'blocked')
  assert.equal(p.messages.length, 0)
  await publish()
  await button('Map').click()
  await button('Messages', map).click()
  await quick(task.title)
  await dialog.getByRole('button', { name: /Review result/ }).click()
  await dialog.getByText(/One-time update.*Scout/).waitFor()
  await dialog.getByText(/After approval.*Title \+ report/).waitFor()
  await click('Accept result')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, ['task', 'resolve'])
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].to, 'agent-2')
  assert.equal(p.messages[0].oneTime, true)
  assert.ok(p.messages[0].defer)
  assert.equal(p.messages[0].task, task.id)
  assert.match(p.messages[0].text, /Found a missing label/)
  await map.locator('.team-map-link').click()
  await map.locator('.mi-row').filter({ hasText: 'Found a missing label' }).click()
  await dialog.getByRole('heading', { name: 'One-time update', exact: true }).waitFor()
  assert.deepEqual(errors, [])
})

test('turn off updates for one assignment, edit back to rules and keep settings out of new tasks', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, p, relay, dialog, actions, errors, quick, click, summary, mode, assign } = app
  await mode.selectOption('off')
  await assign.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(p.tasks[0].completionUpdate, { mode: 'off' })
  await quick(p.tasks[0].title)
  await dialog.getByText(/Automatic completion updates are off/).waitFor()
  await click('Edit')
  await summary.click()
  assert.equal(await mode.inputValue(), 'off')
  await mode.selectOption('rules')
  await click('Save changes')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(p.tasks[0].completionUpdate, undefined)
  assert.equal(p.completionRules.length, 1)
  assert.deepEqual(actions, ['task', 'editTask'])
  await quick(p.tasks[0].title)
  await dialog
    .locator('summary')
    .filter({ hasText: /On completion.*Scout/ })
    .click()
  await dialog.getByText('Use the project rule', { exact: true }).waitFor()
  await click('Close')
  await page.locator('header').getByTitle('New task').click()
  await summary.click()
  assert.equal(await mode.inputValue(), 'rules')
  await click('Close')
  const task = p.tasks[0]
  task.status = 'working'
  relay.complete(p, p.workers[0], task, 'Complete')
  assert.equal(p.messages[0].completionRule, 'standing')
  assert.equal(p.messages[0].to, 'agent-1')
  assert.deepEqual(errors, [])
})

test('a saved task draft keeps the chosen one-time address and blocks silent transfer to a new owner', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, dialog, click, summary, mode, assign, updates, recipient, errors, p } = app
  await mode.selectOption('once')
  await recipient.selectOption('agent-2')
  await updates.getByLabel('Delivery').selectOption('now')
  await updates.getByLabel('Note to recipient (optional)').fill('Review the error labels')
  await click('Close')
  await page.locator('header').getByTitle('New task').click()
  await dialog.locator('summary').filter({ hasText: 'Unsent tasks' }).click()
  await click('Resume draft')
  await summary.click()
  assert.equal(await mode.inputValue(), 'once')
  assert.equal(await recipient.inputValue(), 'agent-2')
  assert.equal(await updates.getByLabel('Delivery').inputValue(), 'now')
  assert.equal(
    await updates.getByLabel('Note to recipient (optional)').inputValue(),
    'Review the error labels',
  )
  await dialog.getByRole('combobox', { name: /Assign to/ }).selectOption('agent-1')
  await summary.getByText('Choose the recipient again').waitFor()
  assert.ok(await assign.isDisabled())
  await summary.click()
  await recipient.selectOption('agent-0')
  await assign.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(p.tasks[0].completionUpdate.from, 'agent-1')
  assert.equal(p.tasks[0].completionUpdate.to, 'agent-0')
  assert.equal(p.tasks[0].completionUpdate.defer, false)
  assert.deepEqual(errors, [])
})
