// Offline Chromium. Model the interval between another tab's write and its storage event.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const library = 'relay:workspace-layouts:v1'

async function start(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, actions, errors } = app
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  await button('Zoom in').click()
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  await page.getByLabel('Layout name', { exact: true }).fill('Review board')
  await button('Save layout').click()
  await button('Edit layout Review board').waitFor()
  await button('Close settings').click()
  await button('Reset zoom').click()
  await button('Office').click()
  const quick = async () => {
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByRole('combobox', { name: 'Search workspace' })
    await input.fill('Review board')
    const option = page.getByRole('option', { name: /Review board.*Saved layout/, selected: true })
    await option.waitFor()
    return { input, option }
  }
  return { ...app, quick }
}

for (const method of ['Quick search', 'a pinned shortcut']) {
  test(method + ' does not restore a deleted layout before its storage event arrives', async (t) => {
    const app = await start(t)
    if (!app) return
    const { page, button, quick } = app
    let target
    if (method === 'Quick search') target = (await quick()).option
    else {
      await button('Project tools').click()
      await button('Edit shortcuts').click()
      await button('Pin Review board layout shortcut').click()
      await button('Done').click()
      await button('Close project tools').click()
      target = button('Review board layout shortcut')
    }
    await target.evaluate((el, key) => {
      localStorage.setItem(key, '[]')
      el.click()
    }, library)
    assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'office')
    await page
      .getByRole('alert')
      .filter({ hasText: /layout.*changed/i })
      .waitFor()
    assert.equal(await page.locator('.team-map').count(), 0)
  })
}

test('a replaced layout with the same name and ID needs a fresh Quick search selection', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, quick } = app
  const { input } = await quick()
  const [peer] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => void window.open('about:blank')),
  ])
  await peer.evaluate((key) => {
    const [layout] = JSON.parse(localStorage.getItem(key))
    layout.prefs.theme = layout.prefs.theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem(key, JSON.stringify([layout]))
  }, library)
  await page.getByText('This selection changed. Choose a result again.').waitFor()
  await input.press('Enter')
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'office')
  await input.press('ArrowDown')
  await input.press('Enter')
  await page.locator('.team-map').waitFor()
  assert.ok(
    await page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem('relay:prefs')).theme ===
        JSON.parse(localStorage.getItem(key))[0].prefs.theme,
      library,
    ),
  )
})

test('Settings preserves the current panes and Map when a saved group changes scope before restore', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, actions, errors } = app
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  await button('Zoom in').click()
  await button('Move Ari').press('ArrowRight')
  await page.getByRole('button', { name: /^Find agent/ }).click()
  await page.getByRole('searchbox', { name: /^Search .*agents/ }).fill('Morgan')
  await button('Show 2 matches').click()
  await settings()
  await page.getByRole('checkbox', { name: /Include Map group/ }).check()
  await page.getByLabel('Layout name', { exact: true }).fill('Pair')
  await button('Save layout').click()
  await button('Edit layout Pair').waitFor()
  await button('Close settings').click()
  await button('Show all agents').click()
  await button('Reset zoom').click()
  await button('Reset layout').click()
  await button('Office').click()
  const keys = await page.evaluate((library) => {
    const [{ map }] = JSON.parse(localStorage.getItem(library))
    localStorage.setItem('relay:files-dock:v1', JSON.stringify({ side: 'left', width: 550 }))
    localStorage.setItem('relay:terminal-dock:v1', JSON.stringify({ dock: true, height: 390 }))
    return [
      'relay:view',
      'relay:prefs',
      'relay:files-dock:v1',
      'relay:terminal-dock:v1',
      'relay:map-appearance:v1',
      map.key + ':zoom',
      map.key + ':positions',
    ]
  }, library)
  await settings()
  const state = () => page.evaluate((keys) => keys.map((key) => localStorage.getItem(key)), keys)
  const before = await state()
  const restore = button('Restore layout Pair')
  await restore.evaluate((el, library) => {
    const [layout] = JSON.parse(localStorage.getItem(library))
    layout.map.key = 'relay:map:v1:["other-fixture",false,null]'
    localStorage.setItem(library, JSON.stringify([layout]))
    el.click()
  }, library)
  assert.deepEqual(await state(), before)
  await page
    .getByRole('region', { name: 'Saved layouts' })
    .getByText(/changed in another tab/)
    .waitFor()
  await page.evaluate((key) => window.dispatchEvent(new StorageEvent('storage', { key })), library)
  assert.ok(await restore.isDisabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
