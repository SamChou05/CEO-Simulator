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
  assert.equal(await to.inputValue(), ids[0])
  await page.getByLabel('Message', { exact: true }).fill('Share the new index')
  await from.selectOption({ label: labels[0] })
  assert.equal(await from.locator('option:checked').getAttribute('title'), labels[0])
  assert.equal(await to.inputValue(), '')
  assert.equal(await to.locator('option').count(), 2)
  assert.ok(await button('Send message').isDisabled())
  await to.selectOption({ label: labels[1] })
  assert.equal(await to.locator('option:checked').getAttribute('title'), labels[1])
  await button('Send message').click()
  const sent = await page.evaluate(() => window.events.find((e) => e.type === 'message').data)
  assert.deepEqual([sent.from, sent.to], ids)
  project.workers[1].archived = true
  await show({ kind: 'task' })
  assert.equal(await select('Assign to').locator('option:checked').textContent(), name + ' · Engineer · main')

  // A roster refresh cannot choose a recipient on behalf of an open draft.
  project.activityStale = true
  await show({ kind: 'message' })
  assert.equal(await to.inputValue(), '')
  project.activityStale = false
  await show({ kind: 'message' })
  assert.equal(await to.inputValue(), '')
  await from.selectOption(ids[0])
  assert.equal(await button('Create a recipient').count(), 1)
  assert.deepEqual(errors, [])
})

test('a sender collision keeps the draft unsent until an explicit new recipient is chosen', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  const workers = ['a', 'b', 'c'].map((id) => ({ id, name: 'Lee', role: 'Writer', chat: [], skin: 0 }))
  const p = { id: 'p', name: 'Docs', workers, tasks: [], messages: [], issues: [], notes: [], events: [] }
  const show = (changes = {}) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, ...changes },
        { kind: 'message', worker: 'a', source: 'b' },
      ],
    )
  const select = (name) => page.getByRole('combobox', { name, exact: true })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const from = select('From')
  const to = select('To')
  const files = page.getByLabel('Relevant files')
  const defer = page.getByRole('checkbox', { name: /Deliver with next assignment/ })
  await show()
  assert.equal(await to.inputValue(), 'b')
  await page.getByLabel('Message', { exact: true }).fill('Review privately')
  await files.fill('notes.md')
  await defer.check()
  await from.selectOption('b')
  assert.equal(await to.inputValue(), '')
  assert.equal(await to.locator('option[value=b]').count(), 0)
  assert.equal(await button('Create a recipient').count(), 0)
  await files.press('Enter')
  await button('Question').click()
  await from.selectOption('c')
  await show({ activityStale: true, workers: workers.toReversed() })
  await show()
  assert.equal(await to.inputValue(), '')
  assert.ok(await button('Send question').isDisabled())
  await page.locator('form').evaluate((form) => form.requestSubmit())
  await button('Message').click()
  assert.equal(await page.getByLabel('Message', { exact: true }).inputValue(), 'Review privately')
  assert.equal(await files.inputValue(), 'notes.md')
  assert.ok(await defer.isChecked())
  await to.selectOption('a')
  await from.selectOption('b')
  assert.equal(await to.inputValue(), 'a')
  await show({ workers: [...workers, { ...workers[0] }] })
  assert.ok(await button('Send message').isDisabled())
  await show({ workers: workers.toReversed() })
  assert.equal(await to.inputValue(), 'a')
  assert.deepEqual(await page.evaluate(() => window.events), [])
  await button('Send message').click()
  const sent = await page.evaluate(() => window.events.filter((e) => e.type === 'message'))
  assert.equal(sent.length, 1)
  const { from: sender, to: recipient, text, defer: deferred } = sent[0].data
  assert.deepEqual([sender, recipient, text, deferred], ['b', 'a', 'Review privately', true])
  assert.deepEqual(errors, [])
})
