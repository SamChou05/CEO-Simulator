import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('workers choose whether to receive delegated tasks independently of roles and queue state', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const worker = { id: 'api', name: 'Tess', role: 'Developer', skin: 1, queuePaused: true, chat: [] }
  const p = {
    id: 'garden',
    name: 'Garden',
    branch: 'main',
    cwd: '/fixture',
    workers: [worker],
    tasks: [],
    messages: [],
    issues: [],
  }
  const show = (panel = {}) => page.evaluate((args) => window.show(args), [p, { kind: 'worker', ...panel }])
  const edit = () => show({ id: worker.id })
  const calls = () => page.evaluate(() => window.events.splice(0).filter((x) => x.type))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const choice = page.getByRole('checkbox', { name: 'Receive assignments from lead', exact: true })
  const save = button('Save changes')

  await page.setViewportSize({ width: 1080, height: 800 })
  await show()
  assert.ok(await choice.isChecked())
  await choice.press('Space')
  await button('Use a role preset').click()
  await button('Apply role').click()
  await page.getByLabel('Team lead').check()
  assert.equal(await choice.isChecked(), false)
  await button('Create agent').click()
  const [created] = await calls()
  assert.equal(created.type, 'worker')
  assert.equal(created.data.receiveDelegation, false)
  assert.equal(created.data.lead, true)
  assert.equal(created.data.expectedReceiveDelegation, undefined)

  // A legacy worker accepts delegation even while its queue is paused.
  await edit()
  assert.ok(await choice.isChecked())
  await choice.uncheck()
  await save.click()
  const [updated] = await calls()
  assert.equal(updated.type, 'editWorker')
  assert.equal(updated.data.expectedReceiveDelegation, true)
  assert.equal(updated.data.receiveDelegation, false)
  assert.equal(updated.data.queuePaused, undefined)

  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  worker.receiveDelegation = false
  await show({ worker: worker.id })
  assert.ok(await choice.isChecked())
  await edit()
  assert.equal(await choice.isChecked(), false)
  await choice.check()
  await save.click()
  const [restored] = await calls()
  assert.equal(restored.data.expectedReceiveDelegation, false)
  assert.equal(restored.data.receiveDelegation, true)

  // Another tab opts out while this form holds unrelated changes.
  worker.receiveDelegation = true
  await show()
  await edit()
  const name = page.getByLabel('Agent name')
  await name.fill('Tess updated')
  worker.receiveDelegation = false
  await edit()
  await page.getByRole('alert').waitFor()
  assert.ok(await save.isDisabled())
  assert.ok(await choice.isDisabled())
  await name.press('Enter')
  assert.deepEqual(await calls(), [])
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Use saved setting').click()
  assert.equal(await choice.isChecked(), false)
  assert.equal(await name.inputValue(), 'Tess updated')
  await save.click()
  const [fresh] = await calls()
  assert.equal(fresh.data.expectedReceiveDelegation, false)
  assert.equal(fresh.data.receiveDelegation, false)
  assert.equal(fresh.data.name, 'Tess updated')

  p.workers = []
  await edit()
  await page.getByText('Item unavailable').waitFor()
  assert.equal(await button('Create agent').count(), 0)
  assert.deepEqual(await calls(), [])
  assert.deepEqual(errors, [])
})
