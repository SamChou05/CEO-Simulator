// Offline source bundle with a paused in-memory project. No provider or server.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function preview(t) {
  const app = await start(t)
  if (!app) return
  const { page, dialog, shortcut, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
  await shortcut.press('Enter')
  const connection = dialog.getByRole('combobox', { name: 'Optional connection', exact: true })
  await connection.waitFor()
  await page.evaluate(() => document.fonts.ready)
  const pair = () => connection.locator('option:checked').innerText()
  return { ...app, connection, pair }
}

test('choose a different direction in the trio, rename the sender and review only the confirmed pair', async (t) => {
  const app = await preview(t)
  if (!app) return
  const { page, connection, pair, dialog, click, button, actions, p } = app
  assert.equal(await pair(), 'Rio → Scout')
  assert.equal(await connection.getByRole('option').count(), 7)
  await dialog.getByText(/Final reports are off by default/).waitFor()
  await click('Show details')
  await dialog.getByText(/Inspect the diff and related tests/).waitFor()
  await dialog.getByText(/Check the change for regressions/).waitFor()
  await click('Hide details')
  await connection.selectOption({ label: 'Scout → Rio' })
  await click('Edit Scout')
  await dialog.getByLabel('Agent name').fill('Morgan')
  await click('Done editing')
  await click('Skip Luna')
  assert.equal(await pair(), 'Morgan → Rio')
  assert.equal(await connection.getByRole('option').count(), 3)
  assert.deepEqual(actions, [])
  await click('Create 2 agents')
  const review = button('Review rule', dialog)
  await review.and(page.locator(':focus')).waitFor()
  assert.equal(await review.getAttribute('aria-description'), 'Morgan to Rio')
  // A closed preview can be resumed from the template library after creation.
  await click('Close')
  await button('Project tools').click()
  await click('Team templates')
  await dialog.getByTitle('Build and review trio').click()
  await click('Preview')
  assert.equal(await review.getAttribute('aria-description'), 'Morgan to Rio')
  await review.press('Enter')
  await dialog.getByRole('heading', { name: 'Review template rule' }).waitFor()
  assert.equal(await dialog.getByLabel(/Note to recipient/).inputValue(), '')
  assert.equal(await dialog.getByLabel(/Include the final report/).isChecked(), false)
  assert.equal(await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).inputValue(), 'next')
  await page.keyboard.press('Escape')
  await review.and(page.locator(':focus')).waitFor()
  assert.deepEqual(actions, ['worker', 'worker'])
  assert.equal(p.completionRules, undefined)
  await click('Review rule')
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  const [rule] = p.completionRules
  const name = (id) => p.workers.find((worker) => worker.id === id).name
  assert.deepEqual(
    [name(rule.from), name(rule.to), rule.defer, rule.includeResult],
    ['Morgan', 'Rio', true, false],
  )
  assert.deepEqual(actions, ['worker', 'worker', 'completionRule'])
  assert.equal(p.tasks.length + p.messages.length, 0)
})

test('phone setup can skip a rule without removing either agent, and never substitutes a skipped recipient', async (t) => {
  const app = await preview(t)
  if (!app) return
  const { page, dialog, connection, pair, button, click, shortcut, actions, p } = app
  await page.setViewportSize({ width: 320, height: 568 })
  const body = dialog.locator('.rt-trio')
  assert.ok(
    await body.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
  )
  await button('Skip Scout', dialog).tap()
  assert.equal(await pair(), 'No connection')
  assert.equal(await connection.getByRole('option', { name: /Scout/ }).count(), 0)
  await click('Close')
  await shortcut.tap()
  assert.equal(await pair(), 'Rio → Scout')
  await connection.selectOption({ label: 'No connection' })
  await dialog.getByText(/without a rule/).waitFor()
  assert.deepEqual(actions, [])
  await button('Create 3 agents', dialog).tap()
  await button('Open Map', dialog).and(page.locator(':focus')).waitFor()
  assert.equal(await button('Review rule', dialog).count(), 0)
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, ['worker', 'worker', 'worker'])
  assert.equal(p.completionRules, undefined)
  assert.equal(p.tasks.length + p.messages.length, 0)
})

test('default connection keeps the review note and shares reports only after an explicit choice and save', async (t) => {
  const app = await preview(t)
  if (!app) return
  const { dialog, click, p, actions, connection } = app
  await connection.selectOption({ label: 'Luna → Rio' })
  await connection.selectOption({ label: 'Rio → Scout' })
  await click('Create 3 agents')
  await click('Review rule')
  assert.match(await dialog.getByLabel(/Note to recipient/).inputValue(), /Check the change for regressions/)
  const include = dialog.getByLabel(/Include the final report/)
  assert.equal(await include.isChecked(), false)
  await include.check()
  await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
  assert.deepEqual(actions, ['worker', 'worker', 'worker'])
  assert.equal(p.completionRules, undefined)
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  await dialog.getByText(/Saving a rule sends no message/).waitFor()
  const [rule] = p.completionRules
  assert.equal(rule.from, p.workers.find((worker) => worker.name === 'Rio').id)
  assert.equal(rule.to, p.workers.find((worker) => worker.name === 'Scout').id)
  assert.ok(rule.includeResult && !rule.defer)
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  assert.equal(p.tasks.length + p.messages.length, 0)
})
