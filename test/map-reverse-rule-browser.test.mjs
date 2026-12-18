// Offline production UI, in-memory SQLite and a paused coordinator.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function openPair(app, names = ['Rio', 'Scout']) {
  const { page, p, relay, button, assignment, map } = app
  await assignment.waitFor()
  p.workers = names.map((name, skin) => ({
    id: 'agent-' + skin,
    name,
    skin,
    role: skin ? 'Reviewer' : 'Builder',
    chat: [],
  }))
  const rule = {
    id: 'outbound',
    from: 'agent-0',
    to: 'agent-1',
    fromAccount: 'default',
    toAccount: 'default',
    note: 'Only for the reviewer',
    defer: false,
    includeResult: true,
    titleContains: 'checkout',
  }
  p.completionRules = [rule]
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await publish()
  await button('Map').click()
  await button('Rules 1', map).click()
  await map.getByRole('button', { name: /^Show on map ·/ }).click()
  const reverse = map.getByRole('button', { name: /^Add reverse rule/ })
  await reverse.waitFor()
  return { publish, reverse, rule }
}

test('add the other direction with fresh settings and review before saving', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, actions, dialog, button, click, errors, map } = app
  const { reverse, rule } = await openPair(app)
  assert.equal(await reverse.getAttribute('aria-label'), 'Add reverse rule · Scout → Rio')
  const before = structuredClone(rule)
  await reverse.press('Enter')
  await dialog.getByText('New rule', { exact: true }).waitFor()
  assert.deepEqual(await dialog.locator('.rule-pair strong').allTextContents(), ['Scout', 'Rio'])
  assert.equal(await dialog.getByLabel(/Note to recipient/).inputValue(), '')
  assert.equal(await dialog.getByLabel(/Include the final report/).isChecked(), false)
  assert.equal(await dialog.getByRole('combobox', { name: /^Delivery/ }).inputValue(), 'next')
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  await page.setViewportSize({ width: 320, height: 568 })
  await reverse.tap()
  await dialog.getByText('New rule', { exact: true }).waitFor()
  assert.deepEqual(actions, [])
  await click('Save rule')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, ['completionRule'])
  assert.equal(p.completionRules.length, 2)
  assert.deepEqual(
    p.completionRules.find((r) => r.id === rule.id),
    before,
  )
  const saved = p.completionRules.find((r) => r.from === rule.to && r.to === rule.from)
  assert.ok(saved)
  assert.equal(saved.note, '')
  assert.equal(saved.defer, true)
  assert.equal(saved.includeResult, false)
  assert.equal(saved.titleContains, undefined)
  assert.deepEqual(p.messages, [])
  await button('Rules 2', map).waitFor()
  await reverse.waitFor({ state: 'hidden' })
  assert.equal(await map.locator('.mi-rule').count(), 2)
  assert.deepEqual(errors, [])
})

test('a new version under a held key, a competing save or an invalid reverse route cannot become an edit', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, actions, dialog, button, click, errors } = app
  const { reverse, publish, rule } = await openPair(app, ['Sam', 'Sam'])
  await reverse.focus()
  await page.keyboard.down('Space')
  rule.id = 'incoming-version'
  rule.note = 'Updated while holding Space'
  await publish()
  // Publishing enqueues a snapshot. Release the key only once the new
  // version is on screen, including when the browser is under load.
  await page.locator('.mi-rule').getByText(rule.note, { exact: false }).waitFor()
  await page.keyboard.up('Space')
  assert.equal(await dialog.count(), 0)
  await reverse.click()
  await button('Save rule', dialog).waitFor()
  assert.equal(await button('Save rule', dialog).isEnabled(), true)
  const other = { ...rule, from: rule.to, to: rule.from, id: 'second', paused: true }
  p.completionRules.push(other)
  await publish()
  await dialog.getByText(/changed. Reopen the connection/).waitFor()
  assert.equal(await button('Save rule', dialog).isDisabled(), true)
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await reverse.count(), 0)
  p.completionRules.push({ ...other, id: 'duplicate' })
  await publish()
  await page.locator('.mi-rule').nth(1).waitFor({ state: 'hidden' })
  assert.equal(await reverse.count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
