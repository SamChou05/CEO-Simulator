// Offline production app, paused SQLite coordinator and no provider calls.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t) {
  const app = await start(t)
  if (!app) return
  const { button, click, dialog, form, map, p } = app
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle('Feature squad', { exact: true }).click()
  await click('Preview')
  await click('Create 4 agents')
  await click('Open Map')
  await map.waitFor()
  const connect = async (to = 'Scout') => {
    await button('Connect from Rio', map).dragTo(button('Focus ' + to, map))
    await click('Rule')
    await dialog.getByLabel(/Note to recipient/).waitFor()
  }
  const choice = (name) => dialog.getByRole('checkbox', { name: 'Also notify ' + name, exact: true })
  const more = dialog.getByText('Add recipients', { exact: true })
  const worker = (name) => p.workers.find((w) => w.name === name)
  await connect()
  return { ...app, connect, choice, more, worker }
}

test('one new Map rule can also notify other agents, preserving shared settings and individual addresses', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, dialog, map, click, button, choice, more, connect, worker, actions, errors } = app
  await more.click()
  await choice('Echo').press('Space')
  assert.equal(await choice('Rio').count(), 0)
  assert.equal(await choice('Scout').count(), 0)
  await dialog.getByLabel(/Note to recipient/).fill('Consider compatibility.')
  await dialog.getByLabel('Only matching task titles').check()
  const save = button('Save 2 rules', dialog)
  assert.ok(await save.isDisabled())
  await dialog.getByLabel('Title contains').fill('login')
  await dialog.getByLabel(/Include the final report/).check()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
  await dialog.getByText(/2 recipients.*final report.*use a turn/).waitFor()
  await dialog.getByText(/Shares final reports.*May start 2 turns/).waitFor()
  await click('Message')
  await click('Rule')
  assert.ok(await choice('Echo').isChecked())
  assert.equal(actions.length, 4)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await dialog.locator('.rule-recipients').evaluate((n) => n.clientWidth >= n.scrollWidth))
  await save.tap()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions.slice(4), ['createCompletionRules'])
  assert.equal(p.completionRules.length, 2)
  assert.deepEqual(
    p.completionRules.map((r) => r.to),
    [worker('Scout').id, worker('Echo').id],
  )
  for (const r of p.completionRules) {
    assert.equal(r.from, worker('Rio').id)
    assert.equal(r.note, 'Consider compatibility.')
    assert.equal(r.titleContains, 'login')
    assert.ok(!r.defer && r.includeResult)
  }
  await page.setViewportSize(app.desktop)
  await map.locator('.team-map-link').first().waitFor()
  await connect('Luna')
  assert.equal(await more.count(), 0)
  await click('Cancel')
  await connect()
  await button('Update rule', dialog).waitFor()
  assert.equal(await more.count(), 0)
  assert.deepEqual(errors, [])
})

test('a stale additional recipient must be removed and deliberately selected again', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, dialog, click, button, relay, choice, more, errors, actions, worker } = app
  await more.click()
  await choice('Luna').check()
  await choice('Echo').check()
  const changed = structuredClone(relay.snapshot())
  changed.projects[0].workers.find((w) => w.name === 'Echo').accountId = 'other'
  const publish = (s) => page.evaluate((s) => window.publish(s), s)
  const submit = button('Save 3 rules', dialog)
  await publish(changed)
  await dialog.getByText('Recipient changed').waitFor()
  assert.ok(await submit.isDisabled())
  await publish(relay.snapshot())
  await dialog.getByText('Recipient changed').waitFor()
  assert.ok(await submit.isDisabled())
  await choice('Echo').uncheck()
  assert.ok(await button('Save 2 rules', dialog).isEnabled())
  await choice('Echo').check()
  assert.ok(await submit.isEnabled())
  await click('Cancel')
  assert.equal(actions.length, 4)
  assert.equal(p.completionRules?.length ?? 0, 0)
  assert.deepEqual(errors, [])
})
