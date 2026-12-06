import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('template commands search the current library, preserve task fields and require explicit assignment', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, button, actions, errors, ari } = app
  const template = {
    id: 'daily',
    name: 'Release checks',
    title: 'Run test suite',
    context: 'Use local data',
    files: 'test/',
    expected: 'Results',
    review: false,
  }
  const store = (rows) =>
    page.evaluate(
      ([project, rows]) => {
        localStorage.setItem('relay:templates:' + project, JSON.stringify(rows))
        localStorage.setItem(
          'relay:templates:other',
          JSON.stringify([{ ...rows[0], id: 'foreign', name: 'Release secrets' }]),
        )
      },
      [p.id, rows],
    )
  await store([template])
  await button('Open Ari conversation').click()
  await page.setViewportSize({ width: 320, height: 680 })
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  const menu = page.getByRole('listbox', { name: 'Task templates' })
  await input.fill('/tem')
  await input.press('Enter')
  await menu.getByText('Release checks').waitFor()
  assert.equal(await menu.getByText('Release secrets').count(), 0)
  assert.ok(await menu.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await input.fill('/template unknown')
  await input.press('Enter')
  await page.getByText('No matching templates.').waitFor()
  assert.equal(await button('Open command').isDisabled(), true)
  await input.fill('/template release')
  await menu.getByRole('option').waitFor()
  await store([{ ...template, name: 'Renamed' }])
  await input.press('Enter')
  const choice = page.getByLabel('Task template', { exact: true })
  await page.getByText(/Template changed/).waitFor()
  assert.equal(await choice.inputValue(), '')
  await page.keyboard.press('Escape')
  await store([template])
  await input.fill('/template CHECK')
  await menu.getByText('Release checks').click()
  assert.equal(await choice.inputValue(), 'daily')
  const goal = page.locator('[name=title]')
  assert.equal(await goal.inputValue(), '')
  assert.equal(await page.getByRole('combobox', { name: /Assign to/ }).inputValue(), ari.id)
  await goal.fill('An unrelated draft')
  await button('Use template').click()
  assert.equal(await goal.inputValue(), 'An unrelated draft')
  await button('Replace fields').click()
  assert.equal(await goal.inputValue(), template.title)
  assert.deepEqual(actions, [])
  await button('Assign task').click()
  await choice.waitFor({ state: 'detached' })
  assert.deepEqual(
    actions.map(({ type, title, worker }) => ({ type, title, worker })),
    [{ type: 'task', title: template.title, worker: ari.id }],
  )
  assert.deepEqual(errors, [])
})
