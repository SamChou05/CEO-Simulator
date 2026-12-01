// Real in-memory coordinator, no external checkout, CLI or provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('connect a reviewer from the task, preview sharing and return to the unsubmitted assignment', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, actions, dialog, click, button, errors, desktop, assignment } = app
  await assignment.fill('Update the checkout page')
  p.workers = ['Rio', 'Scout', 'Scout'].map((name, skin) => ({
    id: 'worker-' + skin,
    name,
    skin,
    role: 'Engineer',
    lead: !skin,
    chat: [],
  }))
  const publish = (s = relay.snapshot()) => page.evaluate((s) => window.publish(s), s)
  await publish()
  const draft = button('Use in new task')
  await draft.click()
  const goal = dialog.locator('[name=title]')
  const updates = dialog.locator('.task-updates')
  const summary = updates.locator('summary')
  const target = updates.getByLabel('New completion rule for')
  const review = dialog.locator('[name=review]')
  await goal.fill('Review checkout [v2]')
  await dialog.locator('[name=expected]').fill('Screenshots and tests')
  await review.check()
  await dialog.getByLabel('Draft a mission for my review').check()
  assert.equal(await updates.count(), 0)
  await dialog.getByLabel('Draft a mission for my review').uncheck()
  await summary.click()
  assert.match(await summary.innerText(), /Notify on completion/)
  await target.waitFor()
  const names = await target.locator('option').allTextContents()
  assert.notEqual(names[1], names[2])
  await target.selectOption('worker-1')
  await dialog.getByRole('heading', { name: 'New rule' }).waitFor()
  await dialog.getByLabel('Only matching task titles').check()
  await dialog.getByLabel('Title contains').fill('checkout [v2]')
  await dialog.getByLabel(/Include the final report/).check()
  await dialog.getByText('Preview message', { exact: true }).click()
  await dialog.getByText('Title matches', { exact: true }).waitFor()
  assert.match(
    await dialog.getByRole('region', { name: 'Message preview' }).innerText(),
    /Review checkout \[v2\]/,
  )
  assert.deepEqual(actions, [])
  await click('Save rule')
  await summary.getByText(/After approval → Scout/).waitFor()
  assert.match(await summary.innerText(), /Includes report/)
  assert.equal(await goal.inputValue(), 'Review checkout [v2]')
  assert.equal(await dialog.locator('[name=expected]').inputValue(), 'Screenshots and tests')
  assert.deepEqual(actions, ['completionRule'])
  assert.equal(p.completionRules[0].to, 'worker-1')
  await review.uncheck()
  assert.match(await summary.innerText(), /On completion → Scout/)
  await goal.fill('Review checkout v2')
  assert.match(await summary.innerText(), /No matching updates/)
  await updates.getByText('Title does not match').waitFor()
  await goal.fill('Review CHECKOUT [V2]')
  await updates.getByText('Next assignment · Title + report').waitFor()
  const edit = updates.getByRole('button', { name: /Edit rule for Scout/ })
  await edit.click()
  await click('Cancel')
  assert.equal(await goal.inputValue(), 'Review CHECKOUT [V2]')
  await target.selectOption('worker-2')
  await click('Save rule')
  await summary.getByText(/On completion → 2 agents/).waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await updates.scrollIntoViewIfNeeded()
  assert.ok(await updates.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await page.setViewportSize(desktop)

  const stale = relay.snapshot()
  stale.projects[0].activityStale = true
  await publish(stale)
  await summary.getByText('Waiting for current rules').waitFor()
  assert.equal(await edit.count(), 0)
  const paused = relay.snapshot()
  paused.projects[0].completionRules[0].paused = true
  paused.projects[0].workers[2].accountId = 'another'
  await publish(paused)
  await updates.getByText('Review accounts').waitFor()
  await updates.getByText('Paused', { exact: true }).waitFor()
  assert.equal(await summary.innerText(), 'No matching updates')
  await publish()
  await edit.first().click()
  const removed = relay.snapshot()
  removed.projects[0].completionRules = []
  await publish(removed)
  await dialog.getByText(/This rule or its agents changed/).waitFor()
  assert.ok(await button('Update rule', dialog).isDisabled())
  await click('Close')
  await target.waitFor()
  assert.equal(await goal.inputValue(), 'Review CHECKOUT [V2]')
  await click('Cancel')
  assert.equal(await assignment.inputValue(), 'Update the checkout page')
  assert.deepEqual(actions, ['completionRule', 'completionRule'])
  assert.equal(p.tasks.length, 0)
  assert.equal(p.messages.length, 0)
  assert.deepEqual(errors, [])
})
