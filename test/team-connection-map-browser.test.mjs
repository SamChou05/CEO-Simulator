// Offline production UI with a paused in-memory coordinator and no provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { starters } from '../src/teams/presets.mjs'
import { start } from './helpers/team-project.mjs'

const mobile = { width: 320, height: 568 }

async function team(t, name = 'Feature squad', preset) {
  const app = await start(t)
  if (!app) return
  const { page, button, form, dialog } = app
  if (preset)
    await page.evaluate((item) => localStorage.setItem('relay:teams:v1', JSON.stringify([item])), preset)
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle(name, { exact: true }).click()
  const map = dialog.locator('.rt-flow')
  const routes = () => map.getByRole('img').getAttribute('aria-label')
  const use = (name) => button(name, map).press('Enter')
  const rule = (from, to) =>
    dialog.getByRole('group', { name: 'Rule from ' + from + ' to ' + to, exact: true })
  async function fit(action) {
    assert.ok(await map.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const box = await button(action, dialog).boundingBox()
    assert.ok(box && box.x >= 0 && box.x + box.width <= mobile.width && box.y + box.height <= mobile.height)
  }
  return { ...app, routes, map, use, rule, fit }
}

test('preview tracks renamed and skipped slots and still requires review after creation', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, p, dialog, click, button, routes, map, fit, actions, errors } = app
  await click('Preview')
  assert.equal(await routes(), 'Rio to Echo, Rio to Scout, Scout to Luna')
  await click('Edit Scout')
  await dialog.getByLabel('Agent name').fill('Morgan')
  await click('Done editing')
  await click('Skip Echo')
  assert.equal(await routes(), 'Rio to Morgan, Morgan to Luna')
  await page.setViewportSize(mobile)
  await fit('Create 3 agents')
  await click('Rule details · 1 skipped')
  await dialog.getByText('Agent skipped').waitFor()
  await dialog.getByText('Review the change for regressions.').waitFor()
  assert.deepEqual(actions, [])
  await click('Create 3 agents')
  await button('Review 2 rules', dialog).waitFor()
  assert.equal(await map.count(), 0)
  await click('Review 2 rules')
  await dialog.getByRole('checkbox', { name: 'Notify Morgan when Rio finishes' }).waitFor()
  await dialog.getByRole('checkbox', { name: 'Notify Luna when Morgan finishes' }).waitFor()
  assert.deepEqual(actions, ['worker', 'worker', 'worker'])
  assert.equal(p.completionRules, undefined)
  assert.equal(p.messages.length + p.tasks.length, 0)
  assert.deepEqual(errors, [])
})

test('keyboard selects an existing rule and adds its reverse only to the saved template', async (t) => {
  const app = await team(t)
  if (!app) return
  const { page, dialog, map, click, button, actions, errors, use, rule, fit, routes } = app
  await click('Duplicate')
  await use('Connect agents 3')
  await use('Sender Rio')
  assert.ok(await button('Recipient Rio', map).isDisabled())
  await use('Recipient Scout')
  await use('Edit rule')
  const existing = rule('Rio', 'Scout')
  const note = existing.getByLabel('Note to recipient')
  assert.ok(await existing.evaluate((el) => el === document.activeElement))
  assert.match(await note.inputValue(), /Review the change/)
  await note.fill('Check typed errors')
  await existing.getByLabel('Only matching task titles').check()
  await existing.getByLabel('Title contains').fill('Login')
  await existing.getByLabel('Include the final report').check()
  await button('Back to connections', existing).press('Enter')
  assert.ok(await button('Connect agents 3', map).evaluate((el) => el === document.activeElement))
  await page.setViewportSize(mobile)
  await button('Sender Scout', map).tap()
  await button('Recipient Rio', map).tap()
  await fit('Save team')
  assert.doesNotMatch(await routes(), /Scout to Rio/)
  await use('Add draft rule')
  const reverse = rule('Scout', 'Rio')
  assert.ok(await reverse.evaluate((el) => el === document.activeElement))
  assert.ok(await reverse.getByLabel('Wait for the next assignment').isChecked())
  assert.ok(!(await reverse.getByLabel('Include the final report').isChecked()))
  await reverse.getByLabel('Note to recipient').fill('Follow up on findings')
  assert.match(await routes(), /Scout to Rio/)
  await use('Edit rule')
  assert.equal(await reverse.getByLabel('Note to recipient').inputValue(), 'Follow up on findings')
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:teams:v1')), null)
  await click('Save team')
  await dialog.getByText('Team template saved.').waitFor()
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:teams:v1')))
  assert.equal(saved.rules.length, 4)
  assert.deepEqual(saved.rules[1], {
    from: 1,
    to: 3,
    note: 'Check typed errors',
    includeResult: true,
    defer: true,
    titleContains: 'Login',
  })
  assert.deepEqual(saved.rules.at(-1), {
    from: 3,
    to: 1,
    note: 'Follow up on findings',
    includeResult: false,
    defer: true,
  })
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('an empty template disambiguates duplicate names and discards the pair on roster changes', async (t) => {
  const app = await team(t, 'Bug fix pair')
  if (!app) return
  const { page, dialog, map, click, button, actions, errors, use, routes } = app
  await click('Preview')
  await dialog.getByText('No completion rules for these agents.').waitFor()
  await click('Back to presets')
  await click('Duplicate')
  await use('Connect agents 0')
  assert.equal(await routes(), 'No connections shown')
  await dialog.getByLabel('Agent name').fill('Finn')
  await use('Sender #2 Finn')
  await use('Recipient #1 Finn')
  assert.ok(await button('Save team', dialog).isDisabled())
  await dialog.getByLabel('Agent name').fill('Tester')
  await use('Add draft rule')
  assert.equal(await routes(), 'Finn to Tester')
  await click('Remove agent')
  assert.equal(await map.count(), 0)
  await click('Add agent')
  await use('Connect agents 0')
  assert.equal(await button('Add draft rule', map).count(), 0)
  await click('Cancel')
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:teams:v1')), null)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('large connection previews page by sender without retaining skipped slots', async (t) => {
  const base = starters.find((item) => item.id === 'feature')
  const preset = {
    id: 'large',
    name: 'Large team',
    kind: 'team',
    members: Array.from({ length: 12 }, (_, i) => ({ ...base.members[1], name: 'Dev ' + (i + 1) })),
    rules: [
      ...Array.from({ length: 11 }, (_, i) => ({ ...base.rules[0], from: 0, to: i + 1 })),
      { ...base.rules[0], from: 11, to: 0 },
    ],
  }
  const app = await team(t, preset.name, preset)
  if (!app) return
  const { page, map, click, actions, errors, use, routes, fit, rule } = app
  await click('Preview')
  await use('Proposed connections 12')
  assert.equal(await map.locator('.rt-flow-grid > svg path').count(), 5)
  await use('Next recipients')
  assert.match(await routes(), /Dev 1 to Dev 7/)
  await map.getByLabel('Show sender').selectOption('11')
  assert.equal(await routes(), 'Dev 12 to Dev 1')
  await click('Skip Dev 12')
  assert.doesNotMatch(await routes(), /Dev 12/)
  await click('Back to presets')
  await click('Edit')
  await page.setViewportSize(mobile)
  await use('Connect agents 12')
  await map.getByLabel('Show sender').selectOption('2')
  await map.getByLabel('Find recipient').selectOption('11')
  await fit('Save changes')
  await use('Add draft rule')
  await rule('Dev 3', 'Dev 12').waitFor()
  assert.equal(await routes(), 'Dev 3 to Dev 12')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
