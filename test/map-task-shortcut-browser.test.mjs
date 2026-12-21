// Offline Chromium, real coordinator and a paused in-memory project.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('start a task from a connection and review every applicable rule before assigning to the sender', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, actions, dialog, click, button, errors, assignment, map } = app
  await assignment.waitFor()
  p.workers = ['Luna', 'Rio', 'Scout'].map((name, skin) => ({
    id: 'agent-' + skin,
    name,
    skin,
    role: skin === 1 ? 'Builder' : 'Reviewer',
    chat: [],
  }))
  const rule = (from, to, extra = {}) => ({
    id: 'update-' + from + '-' + to,
    from: p.workers[from].id,
    to: p.workers[to].id,
    fromAccount: 'default',
    toAccount: 'default',
    note: '',
    defer: true,
    includeResult: false,
    ...extra,
  })
  p.completionRules = [
    rule(1, 2, { titleContains: 'checkout', includeResult: true }),
    rule(1, 0),
    rule(2, 1, { paused: true }),
  ]
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await publish()
  await button('Map').click()
  await button('Rules 3', map).click()
  await button('Show on map · Rio → Scout').click()
  await page.setViewportSize({ width: 320, height: 568 })
  const shortcut = button('New task for Rio')
  await shortcut.waitFor()
  assert.equal(await button('New task for Scout').count(), 0)
  await shortcut.tap()
  const target = dialog.getByRole('combobox', { name: /^Assign to/ })
  assert.equal(await target.inputValue(), p.workers[1].id)
  const goal = dialog.locator('[name=title]')
  const updates = dialog.locator('.task-updates')
  await updates.getByText('Waiting for a title').waitFor()
  assert.equal(await updates.locator('.task-update-row').count(), 2)
  assert.deepEqual(actions, [])
  await goal.fill('Fix checkout keyboard focus')
  await updates.getByText('1 with report').waitFor()
  assert.match(await updates.locator('summary').innerText(), /2 agents/)
  await updates.locator('summary').click()
  await updates.locator('.task-update-row').first().waitFor({ state: 'hidden' })
  await updates.locator('summary').click()
  await updates.getByRole('button', { name: 'Edit rule for Scout' }).click()
  await dialog.getByText('Preview message', { exact: true }).click()
  await dialog.getByText('Title matches', { exact: true }).waitFor()
  await click('Close')
  assert.equal(await goal.inputValue(), 'Fix checkout keyboard focus')
  assert.deepEqual(actions, [])
  await click('Assign task')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(p.tasks.length, 1)
  assert.equal(p.tasks[0].worker, p.workers[1].id)
  assert.equal(p.tasks[0].completionUpdate, undefined)
  assert.equal(p.completionRules.length, 3)
  assert.deepEqual(p.messages, [])
  assert.deepEqual(errors, [])
})
