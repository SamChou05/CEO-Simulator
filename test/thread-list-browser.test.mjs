import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('reassignment and messages identify same-name agents after sender filtering', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const name = 'Documentation and localization'
  const ids = ['first-000001', 'second-000001']
  const project = {
    id: 'p',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    workers: ids.map((id) => ({ id, name, role: 'Engineer', branch: 'main', skin: 0, chat: [] })),
    issues: [],
    events: [],
    notes: [],
    messages: [],
    tasks: [{ id: 'docs', worker: ids[0], title: 'Update docs', status: 'queued', at: 1, deps: [] }],
  }
  const show = (panel) => page.evaluate((input) => window.show(input), [project, panel])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = (name) => page.getByRole('combobox', { name, exact: true })
  const labels = ids.map((id) => name + ' · Engineer · ' + id + ' · main')
  await show({ kind: 'task', id: 'docs' })
  await button('Reassign').click()
  const target = select('Reassign to')
  assert.deepEqual(
    await target.locator('option').evaluateAll((options) => options.map((o) => o.title)),
    labels,
  )
  await target.selectOption({ label: labels[1] })
  await button('Reassign task').click()
  assert.equal(await page.evaluate(() => window.events[0].data.worker), ids[1])

  await show({ kind: 'message' })
  const from = select('From'),
    to = select('To')
  assert.deepEqual(await to.locator('option').allTextContents(), labels)
  await from.selectOption({ label: labels[0] })
  assert.equal(await from.locator('option:checked').getAttribute('title'), labels[0])
  assert.equal(await to.locator('option:checked').getAttribute('title'), labels[1])
  await page.getByLabel('Message', { exact: true }).fill('Share the new index')
  await button('Send message').click()
  const sent = await page.evaluate(() => window.events.find((e) => e.type === 'message').data)
  assert.deepEqual([sent.from, sent.to], ids)
  project.workers[1].archived = true
  await show({ kind: 'task' })
  assert.equal(await select('Assign to').locator('option:checked').textContent(), name + ' · Engineer · main')
  assert.deepEqual(errors, [])
})
