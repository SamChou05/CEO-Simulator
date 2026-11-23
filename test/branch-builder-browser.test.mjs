// Offline Chromium with real Relay action handling and a paused in-memory project.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { map, button, dialog, form, click, p } = app
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle('Feature squad', { exact: true }).click()
  await click('Preview')
  await click('Create 4 agents')
  await click('Open Map')
  await map.waitFor()
  await button('Rules', map).click()
  const show = async () => {
    await button('Branch builder', map).click()
    await dialog.getByLabel('Sender', { exact: true }).waitFor()
  }
  const worker = (name) => p.workers.find((w) => w.name === name)
  const choose = (name) => dialog.getByLabel('Sender', { exact: true }).selectOption(worker(name).id)
  const add = (name) => button('Add branch to ' + name, dialog)
  const check = (from, to) => dialog.getByRole('checkbox', { name: 'Activate ' + from + ' → ' + to })
  await show()
  await choose('Rio')
  return { ...app, show, worker, choose, add, check }
}

test('Map branches route by title, keep separate settings and activate only reviewed rules', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, button, click, add, actions, errors, show, check, worker, p, requests } = app
  await button('Connect from Rio', dialog).dragTo(add('Scout'))
  await dialog.getByLabel('Task condition').selectOption('match')
  assert.ok(await button('Review rules', dialog).isDisabled())
  await dialog.getByLabel('Title contains').fill('checkout')
  await dialog.getByLabel('Note to recipient').fill('Check the receipt.')
  await click('Blue')
  await add('Echo').press('Enter')
  await dialog.getByLabel('Task condition').selectOption('match')
  await dialog.getByLabel('Title contains').fill('billing')
  await dialog.getByLabel('Include the final report').check()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
  await dialog.getByLabel('Test title').fill('CHECKOUT form')
  await dialog.getByText('1 of 2 match').waitFor()
  await dialog.getByText('Preview message', { exact: true }).click()
  await dialog.getByText('This title would skip the branch.').waitFor()
  await click('Rename draft')
  await dialog.getByLabel('Draft name').fill('Checkout review')
  await click('Save')
  await click('Close branch builder')
  assert.equal(actions.length, 4)
  await show()
  assert.equal(
    await dialog.getByLabel('Project drafts').locator('option:checked').textContent(),
    'Checkout review',
  )
  await click('Edit branch to Scout')
  assert.equal(await button('Blue', dialog).getAttribute('aria-pressed'), 'true')
  await click('Review 2 rules')
  assert.ok(await button('Save rules', dialog).isDisabled())
  await click('Select deferred updates without reports')
  assert.ok(await check('Rio', 'Scout').isChecked())
  assert.ok(!(await check('Rio', 'Echo').isChecked()))
  await click('Clear')
  await check('Rio', 'Echo').check()
  assert.ok(!(await check('Rio', 'Scout').isChecked()))
  await check('Rio', 'Scout').check()
  await click('Save 2 rules')
  await dialog.getByText('Saved 2 rules', { exact: true }).waitFor()
  assert.equal(p.completionRules.length, 2)
  assert.deepEqual(actions.slice(4), ['createCompletionRules'])
  assert.equal(p.messages.length, 0)
  assert.deepEqual(
    requests[0].rules.map((r) => [
      r.from,
      r.to,
      r.titleContains,
      r.note,
      r.includeResult,
      r.defer,
      r.expectedRule,
    ]),
    [
      [worker('Rio').id, worker('Scout').id, 'checkout', 'Check the receipt.', false, true, null],
      [worker('Rio').id, worker('Echo').id, 'billing', '', true, false, null],
    ],
  )
  await click('Continue editing')
  await add('Luna').click()
  await click('Review 1 rule')
  await check('Rio', 'Luna').check()
  await click('Save 1 rule')
  await dialog.getByText('Saved 1 rule', { exact: true }).waitFor()
  await click('Back to Map')
  await show()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(p.completionRules.length, 3)
  assert.equal(actions.at(-1), 'completionRule')
  assert.deepEqual(errors, [])
})

test('Account changes invalidate a review and lost batch responses retry the same request', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, button, click, add, relay, requests, actions, errors, control, p } = app
  await add('Echo').click()
  await add('Scout').click()
  await click('Review 2 rules')
  await click('Select all')
  const changed = structuredClone(relay.snapshot())
  changed.projects[0].workers.find((w) => w.name === 'Echo').accountId = 'other'
  const publish = (s) => page.evaluate((s) => window.publish(s), s)
  await publish(changed)
  await dialog.getByText(/Agents, rules or the draft changed/).waitFor()
  await publish(relay.snapshot())
  assert.ok(await button('Save 2 rules', dialog).isDisabled())
  await click('Back')
  await click('Check branch to Echo')
  await dialog.getByText(/Remove this draft branch/).waitFor()
  await click('Remove draft branch')
  await add('Echo').click()
  await click('Review 2 rules')
  await click('Select all')
  assert.equal(actions.length, 4)
  // A partial receipt never confirms an atomic batch. No follow-up save runs automatically.
  await page.route('**/api/action', (route) => route.fulfill({ json: { result: ['only-one'] } }), {
    times: 1,
  })
  await click('Save 2 rules')
  await dialog.getByText(/Save unconfirmed/).waitFor()
  assert.equal(requests.length, 0)
  control.lose = true
  await click('Save 2 rules')
  await dialog.getByText(/Save unconfirmed/).waitFor()
  assert.equal(requests.length, 1)
  await click('Save 2 rules')
  await dialog.getByText('Saved 2 rules', { exact: true }).waitFor()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(p.completionRules.length, 2)
  assert.equal(p.messages.length, 0)
  assert.deepEqual(errors, [])
})

test('Draft copies, phone controls and multiple senders keep existing rules intact', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, dialog, button, choose, click, add, worker, check, actions, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await dialog.locator('.bb-diagram').evaluate((el) => el.scrollWidth === el.clientWidth))
  await add('Luna').tap()
  await dialog.getByLabel('Note to recipient').fill('Review this.')
  await click('All branches')
  await choose('Echo')
  await add('Luna').tap()
  await click('Duplicate draft')
  await dialog.getByLabel('Draft name').fill('Two senders')
  await click('Save')
  await click('Review 2 rules')
  await check('Echo', 'Luna').check()
  assert.ok(await dialog.evaluate((d) => d.scrollWidth <= d.clientWidth))
  assert.ok(await dialog.locator('.bb-review').evaluate((d) => d.scrollWidth <= d.clientWidth))
  await click('Save 1 rule')
  await dialog.getByText('Saved 1 rule', { exact: true }).waitFor()
  await click('Continue editing')
  assert.equal(p.completionRules[0].from, worker('Echo').id)
  await click('Delete draft')
  await click('Delete')
  await button('Review 1 rule', dialog).waitFor()
  assert.equal(
    await dialog.getByLabel('Project drafts').locator('option:checked').textContent(),
    'Untitled draft',
  )
  await choose('Echo')
  await click('Edit branch to Luna')
  await click('Open saved rule')
  await button('Update rule', dialog).waitFor()
  assert.deepEqual(actions.slice(4), ['completionRule'])
  assert.equal(p.completionRules.length, 1)
  assert.deepEqual(errors, [])
})
