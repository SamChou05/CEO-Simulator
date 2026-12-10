import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'
import { start } from './helpers/team-project.mjs'

// The real create/review flow with an offline, paused coordinator.
test('first Messages leads back to the saved rule by keyboard or touch without submitting work', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, map, assignment, shortcut, click, button, dialog, p, errors, actions } = app
  await page.setViewportSize({ width: 1280, height: 800 })
  const text = 'Check tab order when the editor closes.'
  await assignment.fill(text)
  await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
  await shortcut.click()
  await click('Create 3 agents')
  await click('Review rule')
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  await button('Open Map', dialog).press('Enter')
  await map.locator('.team-map-link').waitFor()

  const view = button('View rules', map)
  const rules = button('Rules 1', map)
  const row = map
    .getByRole('region', { name: 'Rules by direction' })
    .getByText('Rio → Scout', { exact: true })
  await button('Messages', map).click()
  const inspector = map.getByRole('complementary', { name: 'Map inspector' })
  await inspector.getByText(/matching task finishes/).waitFor()
  assert.equal(await map.locator('.team-map-link').count(), 0)
  await view.press('Enter')
  await row.waitFor()
  assert.equal(await rules.getAttribute('aria-pressed'), 'true')
  assert.ok(await rules.evaluate((button) => button.matches(':focus')))

  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('.team-map[data-dock="bottom"]').waitFor()
  await button('Hide connections', map).tap()
  await button('Messages', map).tap()
  await map.locator('.team-map-board').getByText('No messages yet.').waitFor()
  assert.equal(await inspector.isVisible(), false)
  const box = await view.boundingBox()
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= 390 && box.y + box.height <= 844)
  await view.tap()
  await row.waitFor()
  assert.equal(await rules.getAttribute('aria-pressed'), 'true')
  assert.equal(await assignment.inputValue(), text)
  assert.equal(p.messages.length, 0)
  assert.equal(p.tasks.length, 0)
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  assert.deepEqual(errors, [])
})

test('first Messages hint excludes hidden history, selections, filtered scopes and unusable rules', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { show, project, page, button, errors } = app
  const rule = {
    id: 'done',
    from: 'Nova',
    to: 'Pip',
    fromAccount: 'default',
    toAccount: 'default',
    defer: true,
  }
  const workers = project.workers.map((w) =>
    w.id === rule.from || w.id === rule.to ? { ...w, role: 'Release team' } : w,
  )
  const p = { ...project, demo: false, workers, messages: [], completionRules: [rule] }
  const guide = button('View rules')
  await show(p)
  await button('Messages').click()
  await guide.waitFor()
  const filter = page.getByLabel('Filter messages')
  await filter.selectOption('Pending')
  await page.getByText('No matching messages').waitFor()
  assert.equal(await guide.count(), 0)
  await filter.selectOption('All')
  await guide.waitFor()
  await button('Focus Nova').click()
  assert.equal(await guide.count(), 0)
  await button('Clear selection').click()
  await guide.waitFor()
  await page.getByRole('button', { name: /^Find agent/ }).click()
  await page.getByRole('searchbox').fill('Release team')
  await button('Show 2 matches').click()
  await button('Rules 1').waitFor()
  assert.equal(await guide.count(), 0)
  await button('Show all agents').click()
  await guide.waitFor()

  for (const change of [
    { completionRules: [] },
    { completionRules: [{ ...rule, paused: true }] },
    { completionRules: [{ ...rule, fromAccount: 'other' }] },
    { completionRules: [rule, { ...rule, id: 'another' }] },
    { workers: [...p.workers, p.workers.find((w) => w.id === 'Nova')] },
    { activityStale: true },
    { storageHold: true },
    { messages: project.messages },
    { messages: [{ ...project.messages[0], dismissed: true }] },
  ]) {
    await show({ ...p, ...change })
    assert.equal(await guide.count(), 0)
    await show(p)
    await guide.waitFor()
  }
  await show(p, 'audit')
  await button('Messages').click()
  assert.equal(await guide.count(), 0)
  assert.deepEqual(errors, [])
})
