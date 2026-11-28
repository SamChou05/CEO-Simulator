// The production app creates a team against a paused, in-memory SQLite
// coordinator. Chromium is offline and no agents or tools are launched.
import assert from 'node:assert/strict'
import test from 'node:test'
import { starters } from '../src/teams/presets.mjs'
import { start } from './helpers/team-project.mjs'

async function setup(t, custom) {
  const app = await start(t)
  if (!app) return
  const { page, button, dialog, form, click, actions } = app
  if (custom)
    await page.evaluate((preset) => localStorage.setItem('relay:teams:v1', JSON.stringify([preset])), custom)
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle(custom?.name ?? 'Feature squad', { exact: true }).click()
  await click('Preview')
  assert.equal(await button('Review 3 rules', dialog).count(), 0)
  await click('Create 4 agents')
  await button('Review 3 rules', dialog).waitFor()
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'worker'])
  const row = (to, from) =>
    dialog.getByRole('checkbox', { name: 'Notify ' + to + ' when ' + from + ' finishes' })
  return { ...app, row }
}

test('review rules together, select only two directions, save in one request and inspect the Map', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, dialog, click, button, row, actions, map, errors } = app
  const primary = dialog.locator('button.rd-primary')
  assert.equal(await primary.innerText(), 'Review 3 rules')
  assert.equal(await primary.evaluate((el) => el.matches(':focus')), true)
  await page.keyboard.press('Enter')
  const save = button('Save rules', dialog)
  assert.equal(await save.isDisabled(), true)
  assert.ok(
    await dialog
      .getByRole('heading', { name: 'Choose completion rules' })
      .evaluate((el) => el.matches(':focus')),
  )
  await click('Select all')
  assert.equal(await row('Echo', 'Rio').isChecked(), true)
  await click('Back to team')
  assert.equal(p.completionRules?.length ?? 0, 0)
  assert.equal(await primary.evaluate((el) => el.matches(':focus')), true)
  await page.keyboard.press('Enter')
  await row('Scout', 'Rio').press('Space')
  await row('Luna', 'Scout').check()
  const submit = button('Save 2 rules', dialog)
  await page.setViewportSize({ width: 320, height: 568 })
  assert.ok(await dialog.locator('.rt-rule-review').evaluate((n) => n.scrollWidth <= n.clientWidth))
  const frame = await dialog.boundingBox()
  for (const target of [button('Close', dialog), submit, button('Back to team', dialog)]) {
    const box = await target.boundingBox()
    assert.ok(box.y >= frame.y && box.y + box.height <= frame.y + frame.height)
  }
  await submit.tap()
  await dialog.getByText('Saved 2 rules.').waitFor()
  assert.equal(await dialog.getByText('Rule active').count(), 2)
  assert.equal(await button('Review rule', dialog).count(), 1)
  assert.equal(await primary.innerText(), 'Review rule')
  assert.equal(await primary.evaluate((el) => el.matches(':focus')), true)
  const next = await primary.boundingBox()
  assert.ok(next.y >= frame.y && next.y + next.height <= frame.y + frame.height)
  assert.deepEqual(actions.slice(4), ['createCompletionRules'])
  const name = (id) => p.workers.find((w) => w.id === id).name
  assert.deepEqual(
    p.completionRules.map((r) => [name(r.from), name(r.to)]),
    [
      ['Rio', 'Scout'],
      ['Scout', 'Luna'],
    ],
  )
  assert.equal(p.tasks.length + p.messages.length, 0)
  await page.setViewportSize(app.desktop)
  await click('Open Map')
  await map.locator('.team-map-link').first().waitFor()
  assert.equal(await map.locator('.team-map-link').count(), 2)
  assert.deepEqual(errors, [])
})

test('freeze the reviewed recipients on changes and retry a lost batch response under one key', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, relay, dialog, click, button, errors, requests, control } = app
  await click('Review 3 rules')
  await click('Select all')
  const submit = button('Save 3 rules', dialog)
  const current = () => structuredClone(relay.snapshot())
  const publish = (s) => page.evaluate((snapshot) => window.publish(snapshot), s)
  for (const edit of [
    (w) => (w.role = 'Different role'),
    (w) => (w.accountId = 'other'),
    (w) => (w.archived = true),
    (w) => (w.threadAccountMismatch = true),
  ]) {
    const changed = current()
    edit(changed.projects[0].workers.find((w) => w.name === 'Rio'))
    await publish(changed)
    await dialog.getByText(/Go back to check the current rules/).waitFor()
    assert.equal(await submit.isDisabled(), true)
    await publish(current())
    await dialog.getByText(/Go back to check the current rules/).waitFor({ state: 'hidden' })
  }
  assert.equal(requests.length, 0)
  control.lose = true
  await submit.click()
  await dialog.getByText(/Save unconfirmed/).waitFor()
  assert.equal(p.completionRules.length, 3)
  await submit.click()
  await dialog.getByText('Saved 3 rules.').waitFor()
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0], requests[1])
  assert.equal(p.completionRules.length, 3)
  assert.equal(p.messages.length, 0)
  assert.deepEqual(errors, [])
})

test('require individual checks for final reports and immediate delivery, and preserve the title filter', async (t) => {
  const custom = structuredClone(starters.find((item) => item.id === 'feature'))
  custom.id = 'custom'
  custom.name = 'Mixed settings'
  Object.assign(custom.rules[0], { titleContains: 'Login', includeResult: true })
  custom.rules[1].defer = false
  const app = await setup(t, custom)
  if (!app) return
  const { p, dialog, click, button, row, errors, actions } = app
  await click('Review 3 rules')
  assert.equal(await button('Select all', dialog).count(), 0)
  await dialog.getByText(/May steer work/).waitFor()
  await dialog.getByText(/Includes the final report/).waitFor()
  await dialog.getByText(/Title contains/).waitFor()
  await row('Echo', 'Rio').check()
  await click('Save 1 rule')
  await dialog.getByText('Saved 1 rule.').waitFor()
  assert.equal(actions.at(-1), 'completionRule')
  assert.equal(p.completionRules.length, 1)
  const [saved] = p.completionRules
  assert.ok(saved.includeResult && saved.defer)
  assert.equal(saved.titleContains, 'Login')
  await click('Review 2 rules')
  assert.equal(await row('Echo', 'Rio').count(), 0)
  assert.deepEqual(errors, [])
})
