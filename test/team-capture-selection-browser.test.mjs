import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('capture previews the renamed pair and the exact update retained after omitting a role', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, button, form, dialog, click, relay, actions, errors } = app
  await button('More actions', form).click()
  await button('Team templates', form).click()
  const snapshot = relay.snapshot()
  const [project] = snapshot.projects
  project.workers = ['Builder', 'Tester', 'Reviewer'].map((name, skin) => ({
    id: 'fixture-' + skin,
    name,
    role: name,
    skin,
    chat: [],
  }))
  const update = {
    from: 'fixture-0',
    fromAccount: 'default',
    toAccount: 'default',
    titleContains: 'Release',
    includeResult: true,
    defer: false,
    note: 'Check the release report.',
  }
  project.completionRules = [
    { ...update, id: 'fixture-review', to: 'fixture-2' },
    { ...update, id: 'fixture-test', to: 'fixture-1', note: 'Check test coverage.' },
  ]
  await page.evaluate((s) => window.publish(s), snapshot)
  await click('Capture team')
  await dialog.getByLabel('Agent name').fill('Morgan')
  await click('Choose agents')
  await dialog.getByRole('checkbox', { name: 'Include Tester' }).uncheck()
  await dialog.getByRole('searchbox').fill('Tester')
  const roster = dialog.locator('details').filter({ has: page.getByText('Agents in template · 2') })
  await roster.locator('summary').click()
  assert.deepEqual(await roster.locator('li').allTextContents(), ['Morgan · Builder', 'Reviewer · Reviewer'])
  const preview = dialog.locator('details').filter({ has: page.getByText('Included completion rules · 1') })
  await preview.locator('summary').click()
  assert.deepEqual(await preview.locator('strong bdi').allTextContents(), ['Morgan', 'Reviewer'])
  const review = await preview.innerText()
  assert.match(review, /Task title and final report/)
  assert.match(review, /As soon as possible/)
  assert.match(review, /Title contains “Release”/)
  assert.match(review, /Check the release report\./)
  assert.doesNotMatch(review, /Tester|Check test coverage/)

  await click('Apply selection')
  await click('Save team')
  await dialog.getByText('Team template saved.').waitFor()
  const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('relay:teams:v1')))
  assert.deepEqual(
    saved.members.map((m) => m.name),
    ['Morgan', 'Reviewer'],
  )
  assert.deepEqual(saved.rules, [
    {
      from: 0,
      to: 1,
      titleContains: 'Release',
      includeResult: true,
      defer: false,
      note: update.note,
    },
  ])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
