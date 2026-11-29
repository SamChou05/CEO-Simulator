import assert from 'node:assert/strict'
import test from 'node:test'
import { starters } from '../src/teams/presets.mjs'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:teams:v1'
const team = {
  ...starters.find((item) => item.id === 'trio'),
  id: 'release',
  name: 'Release engineering',
  rules: [{ from: 1, to: 2, defer: true, includeResult: false, note: 'Private release checklist' }],
}
const role = {
  id: 'reliability',
  kind: 'role',
  name: 'Release reviewer',
  members: [{ ...team.members[2], instructions: 'Private verification plan' }],
}

async function setup(t, saved = [team, role], demo = false) {
  const app = await chatProject(t, ({ p }) => {
    p.demo = demo
  })
  if (!app) return
  const { page, errors, actions } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  await page.locator('header h1').waitFor()
  const store = (tab, items, slot = key) =>
    tab.evaluate(
      ([slot, value]) => localStorage.setItem(slot, value),
      [slot, typeof items === 'string' ? items : JSON.stringify(items)],
    )
  await store(page, saved)
  await store(page, [{ ...team, name: 'Demo only' }], key + ':demo')
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const results = page.getByRole('listbox', { name: 'Search results' })
  const dialog = page.getByRole('dialog', { name: 'Team templates' })
  const preview = (preset) => dialog.getByRole('heading', { name: 'Preview · ' + preset.name, exact: true })
  const selected = results.getByRole('option', { selected: true })
  async function find(name) {
    if (!(await input.isVisible())) await page.keyboard.press('ControlOrMeta+k')
    await input.fill(name)
  }
  return { ...app, selected, find, store, input, results, dialog, preview }
}

test('Quick search previews a saved team or role without consuming a chat or an earlier preview', async (t) => {
  const f = await setup(t, [team, role, { ...role, id: 'namesake', name: 'Ari' }])
  if (!f) return
  const { page, button, find, selected, input, results, preview, dialog } = f
  await find('')
  assert.doesNotMatch(await results.innerText(), /Release|Saved role preset|Built-in/)
  await find('Ari')
  await selected.filter({ hasText: 'Engineer' }).waitFor()
  await results.getByRole('option', { name: /Ari.*Saved role preset/ }).waitFor()
  await find('Team templates')
  await selected.filter({ hasText: 'Team templates' }).waitFor()
  await results.getByText('Feature squad').waitFor()
  await results
    .getByText(/Built-in team template/)
    .first()
    .waitFor()
  for (const hidden of ['Private verification plan', 'Private release checklist', 'Demo only']) {
    await find(hidden)
    await page.getByText('No matches. Try another name or phrase.').waitFor()
  }
  await find('Release')
  await selected.filter({ hasText: team.name }).waitFor()
  assert.match(await selected.innerText(), /Saved team template · 3 agents · 1 rule · Garden/)
  await input.press('Enter')
  await preview(team).waitFor()
  await button('Create 3 agents').waitFor()
  assert.equal(await button('Back').count(), 0)
  await button('Rule details').click()
  assert.match(await dialog.innerText(), /Private release checklist/)
  await find(role.name)
  await input.press('Enter')
  await preview(role).waitFor()
  await button('Create agent').waitFor()
  await button('Back').click()
  await preview(team).waitFor()
  await button('Back to presets').click()
  await dialog.getByRole('heading', { name: team.name, exact: true }).waitFor()
  await button('Close').click()
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Keep this work')
  await page.setViewportSize({ width: 390, height: 844 })
  await find('Release')
  await selected.filter({ hasText: team.name }).waitFor()
  await input.press('ArrowDown')
  await selected.filter({ hasText: role.name }).waitFor()
  assert.ok(await selected.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await input.press('Enter')
  await preview(role).waitFor()
  await button('Close').click()
  await draft.waitFor()
  assert.equal(await draft.inputValue(), 'Keep this work')
  const persisted = await page.evaluate(
    (key) =>
      JSON.stringify([
        sessionStorage,
        history.state,
        Object.entries(localStorage).filter(([item]) => !item.startsWith(key)),
      ]),
    key,
  )
  assert.doesNotMatch(persisted, /Private verification plan|Private release checklist|Release engineering/)
})

test('held selection follows the same revision across reorder, never a changed, deleted or ambiguous preset', async (t) => {
  const f = await setup(t)
  if (!f) return
  const { page, store, input, results, selected, preview, dialog, find, button } = f
  const [other] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => {
      window.open('about:blank')
    }),
  ])
  await find('Release')
  await selected.filter({ hasText: team.name }).waitFor()
  await store(other, [role, team])
  await results.getByRole('option').first().filter({ hasText: role.name }).waitFor()
  assert.match(await selected.innerText(), /Release engineering/)
  const revised = { ...team, rules: [{ ...team.rules[0], note: 'New rule text' }] }
  await store(other, [role, revised])
  await page.getByText('This selection changed. Choose a result again.').waitFor()
  await input.press('Enter')
  assert.ok(await input.isVisible())
  assert.equal(await selected.count(), 0)
  await input.press('ArrowUp')
  await input.press('Enter')
  await preview(revised).waitFor()
  await button('Rule details').click()
  assert.match(await dialog.innerText(), /New rule text/)
  await store(other, [role, { ...revised, id: 'same-name' }])
  await dialog.getByText(/changed or was deleted/).waitFor()
  assert.ok(await button('Create 3 agents').isDisabled())
  await button('Close').click()
  await store(other, [team, { ...team, id: 'same-name' }, role, { ...role, name: 'Alternate' }])
  await find('Release')
  await page.getByText('No matches. Try another name or phrase.').waitFor()
  await store(other, '{')
  await find('team template')
  await results.getByText('Bug fix pair', { exact: true }).click()
  await preview(starters.find((item) => item.id === 'bug')).waitFor()
  await button('Close').click()
  await store(other, [team])
  await find(team.name)
  await selected.filter({ hasText: team.name }).waitFor()
  // No storage event has reached the old result yet, so the new preview
  // must compare the selected revision with what it reads on mount.
  await store(page, [revised])
  await input.press('Enter')
  await dialog.getByText(/changed or was deleted/).waitFor()
  assert.ok(await button('Create 3 agents').isDisabled())
  await button('Close').click()
  await find(team.name)
  await selected.filter({ hasText: team.name }).waitFor()
  await input.press('Enter')
  await preview(team).waitFor()
  // Simulate an update immediately before dispatch, before a storage event.
  await page.evaluate((key) => {
    localStorage.removeItem(key)
    document.querySelector('.rt-preview-actions .rd-primary').click()
  }, key)
  await dialog.getByText(/changed or was deleted/).waitFor()
  assert.ok(await button('Create 3 agents').isDisabled())
})

test('demo quick previews use their own library and do not follow a replaced project', async (t) => {
  const f = await setup(t, [team, role], true)
  if (!f) return
  const { find, input, selected, preview, p, page, publish, dialog, button } = f
  await find('Release')
  await page.getByText('No matches. Try another name or phrase.').waitFor()
  await find('Demo only')
  await selected.filter({ hasText: 'Saved team template' }).waitFor()
  await input.press('Enter')
  await preview({ name: 'Demo only' }).waitFor()
  p.cwd = '/replaced'
  await publish()
  await dialog.getByText(/changed or was deleted/).waitFor()
  assert.ok(await button('Create 3 agents').isDisabled())
})
