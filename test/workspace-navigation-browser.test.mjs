import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('compact navigation remembers expansion and keeps the active destination in sight', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, button, reload, errors, assignment } = app
  const nav = page.getByRole('navigation', { name: 'Workspace' })
  const links = () => nav.getByRole('button').allTextContents()
  const primary = ['Overview', 'Inbox', 'Tasks']
  await assignment.waitFor()
  assert.deepEqual(await links(), [...primary, 'More'])
  await button('More', nav).press('Space')
  await button('Missions', nav).waitFor()
  await reload()
  await assignment.waitFor()
  assert.deepEqual(await links(), [...primary, 'Less', 'Messages', 'Activity', 'Missions'])
  await button('Messages', nav).press('Enter')
  await nav.locator('[aria-current=page]').waitFor()
  await button('Less', nav).press('Enter')
  assert.deepEqual(await links(), [...primary, 'More', 'Messages'])
  assert.equal(await nav.locator('[aria-current=page]').innerText(), 'Messages')
  await button('Tasks', nav).click()
  assert.deepEqual(await links(), [...primary, 'More'])
  await reload()
  await nav.waitFor()
  assert.deepEqual(await links(), [...primary, 'More'])
  assert.deepEqual(errors, [])
})

test('a fresh Office stays quiet and respects an explicit Activity choice across reloads', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, button, reload, assignment, errors } = app
  await assignment.waitFor()
  const sidebar = page.locator('.sidebar')
  const panel = page.getByTitle('Toggle activity')
  assert.equal(await sidebar.getByRole('button', { name: 'Open repository' }).count(), 1)
  assert.equal(await page.locator('.feed').count(), 0)
  assert.equal(await panel.getAttribute('aria-pressed'), 'false')
  assert.equal(await page.getByTitle('Connection settings').count(), 0)
  assert.equal(await page.getByTitle('Zoom in', { exact: true }).count(), 0)
  await button('Threads', sidebar).click()
  await sidebar.getByText('No threads yet.').waitFor()
  assert.equal(await sidebar.getByRole('searchbox').count(), 0)
  await page.keyboard.press('ControlOrMeta+,')
  await button('Workspace').click()
  await page.getByText('Composer, panels and sidebar links').click()
  const feed = page.getByRole('switch', { name: 'Activity panel' })
  assert.equal(await feed.isChecked(), false)
  const layout = page.getByRole('textbox', { name: 'Describe your workspace' })
  await layout.fill('Show activity panel')
  await button('Apply', page.locator('.workspace-prompt')).click()
  assert.ok(await feed.isChecked())
  await button('Close settings').click()
  await page.locator('.feed').waitFor()
  await reload()
  await page.locator('.feed').waitFor()
  await panel.click()
  await page.locator('.feed').waitFor({ state: 'hidden' })
  for (const width of [1360, 1090, 800, 590, 480, 390, 320]) {
    await page.setViewportSize({ width, height: 700 })
    const header = page
      .locator('header')
      .filter({ has: button('Chat view') })
      .first()
    await button('Chat view', header).waitFor()
    assert.equal(await header.getByRole('group', { name: 'Project view' }).getByRole('button').count(), 3)
    assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth), String(width))
  }
  assert.deepEqual(errors, [])
})
