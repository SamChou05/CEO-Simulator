import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('draft coverage counts only the sender’s recent eligible titles without sending updates', async (t) => {
  const app = await start(t)
  if (!app) return
  const { button, click, dialog, form, map, p, relay, page, errors, actions } = app
  await button('More actions', form).click()
  await button('Team templates', form).click()
  await dialog.getByTitle('Feature squad', { exact: true }).click()
  await click('Preview')
  await click('Create 4 agents')
  await click('Open Map')
  const connect = async (name) => {
    await button('Connect from ' + name, map).dragTo(button('Focus Scout', map))
    await click('Rule')
    await dialog.getByText('Preview message', { exact: true }).press('Enter')
  }
  const coverage = dialog.getByRole('status', { name: 'Recent title matches' })
  await connect('Rio')
  await coverage.getByText(/No eligible completed titles/).waitFor()
  const rio = p.workers.find((w) => w.name === 'Rio').id
  const luna = p.workers.find((w) => w.name === 'Luna').id
  const task = (id, title, patch) => ({
    id,
    title,
    worker: rio,
    status: 'completed',
    deps: [],
    at: 1,
    result: 'Private report for ' + id,
    ...patch,
  })
  const snapshot = relay.snapshot()
  snapshot.projects[0].tasks = [
    task('other', 'Fix [UI]', { worker: luna }),
    task('working', 'Fix [UI]', { status: 'working' }),
    task('plan', 'Fix [UI]', { planOnly: true }),
    task('proposal', 'Fix [UI]', { proposal: true }),
    task('duplicate', 'Fix [UI]'),
    task('duplicate', 'Fix [UI]'),
    task('first', 'Fix [UI]'),
    ...Array.from({ length: 7 }, (_, i) => task('plain-' + i, 'Fix UI ' + i)),
    task('ninth', 'Fix [UI]'),
  ]
  await page.evaluate((s) => window.publish(s), snapshot)
  await coverage.getByText(/8 of 8/).waitFor()
  const filter = dialog.getByLabel('Only matching task titles')
  await filter.check()
  const phrase = dialog.getByLabel('Title contains')
  await coverage.getByText(/0 of 8/).waitFor()
  await phrase.fill('[ui]')
  await coverage.getByText(/1 of 8/).waitFor()
  const picker = dialog.getByRole('combobox', { name: 'Preview task' })
  await picker.selectOption('first')
  assert.match(await coverage.innerText(), /1 of 8/)
  assert.doesNotMatch(await dialog.innerText(), /Private report/)
  await dialog.getByLabel(/Include the final report/).check()
  assert.deepEqual((await dialog.innerText()).match(/Private report for [\w-]+/g), [
    'Private report for first',
  ])
  await phrase.fill('missing')
  await coverage.getByText(/0 of 8/).waitFor()
  await filter.uncheck()
  await coverage.getByText(/8 of 8/).waitFor()
  await click('Cancel')
  await connect('Luna')
  await coverage.getByText(/1 of 1/).waitFor()
  assert.match(await coverage.innerText(), /Past tasks won’t send an update/)
  assert.deepEqual(actions, Array(4).fill('worker'))
  assert.equal(p.completionRules?.length ?? 0, 0)
  assert.equal(p.messages.length, 0)
  assert.deepEqual(errors, [])
})
