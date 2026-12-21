// Production browser UI, real coordinator, in-memory project. No provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

for (const width of [1280, 390]) {
  test(
    'Open Map from team setup and follow the saved direction by keyboard at ' + width + 'px',
    async (t) => {
      const app = await start(t)
      if (!app) return
      const { page, dialog, button, shortcut, map, all, relay, p, actions, errors } = app
      await page.setViewportSize({ width, height: width === 1280 ? 720 : 844 })
      const key = (name) => page.keyboard.press(name)
      const focused = (item) => item.and(page.locator(':focus')).waitFor()
      const control = (name) => button(name, map)
      const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
      await page.locator('.first-toolbar').getByRole('button', { name: 'More actions' }).click()
      await shortcut.press('Enter')
      await button('Create 3 agents', dialog).press('Enter')
      await focused(button('Review rule', dialog))
      await key('Enter')
      await dialog.getByRole('combobox', { name: 'Delivery', exact: true }).selectOption('now')
      await button('Save rule', dialog).press('Enter')
      await focused(button('Open Map', dialog))
      await key('Enter')
      await focused(all)
      assert.equal(await all.getAttribute('aria-pressed'), 'true')
      const layer = control('Rules 1')
      for (const tab of [control('Work'), control('Messages'), layer]) {
        await key('Tab')
        await focused(tab)
      }
      assert.match(await layer.getAttribute('aria-description'), /Escape returns here/)
      const list = map.getByRole('region', { name: 'Rules by direction' })
      const row = list.getByRole('button', { name: /^Rio → Scout/ })
      await key('Enter')
      await focused(row)
      // Returning from an edit or receiving a new snapshot must not bounce
      // back to the layer selector or reopen another dialog.
      await key('Enter')
      await button('Update rule', dialog).waitFor()
      await key('Escape')
      await focused(row)
      await key('Tab')
      await focused(control('Show on map · Rio → Scout'))
      await key('Tab')
      const task = control('New task for Rio')
      await focused(task)
      await key('Enter')
      const title = 'Test the password field'
      await focused(dialog.locator('[name=title]'))
      await page.keyboard.insertText(title)
      await button('Assign task', dialog).press('Enter')
      await focused(task)

      // Simulate completion and transport acknowledgement only. The project
      // queue stays paused, and the coordinator generates the actual message.
      const [rule] = p.completionRules
      const [job] = p.tasks
      assert.equal(job.worker, rule.from)
      assert.equal(rule.defer, false)
      const sender = p.workers.find((w) => w.id === rule.from)
      const recipient = p.workers.find((w) => w.id === rule.to)
      relay.complete(p, sender, job, 'Do not share this report')
      assert.equal(p.messages.length, 1)
      assert.equal(p.messages[0].completionRule, rule.id)
      relay.received(p, recipient, p.messages)
      await publish()
      const receipt = control('Latest update · Received · Rio → Scout')
      await receipt.waitFor()
      await focused(task)
      await key('Shift+Tab')
      await focused(receipt)
      await key('Enter')
      await dialog.getByRole('heading', { name: 'Automatic update' }).waitFor()
      const text = await dialog.innerText()
      assert.ok(text.includes(title) && text.includes(rule.note))
      assert.doesNotMatch(text, /Do not share this report/)
      await key('Escape')
      await focused(receipt)
      await key('Escape')
      await focused(layer)
      assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule', 'task'])
      if (width === 390) {
        await control('Show connections').waitFor()
        await all.tap()
        await layer.tap()
        assert.ok(await control('Show connections').isVisible())
        assert.ok(await list.isHidden())
      } else {
        await control('Hide connections').click()
        await all.click()
        await layer.press('Enter')
        await focused(layer)
        assert.equal(await layer.getAttribute('aria-description'), null)
        assert.ok(await list.isHidden())
      }
      assert.deepEqual(errors, [])
    },
  )
}

test('Rules keyboard activation reaches search, preserves a live filter and respects Escape priority', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, show, button, project, errors } = app
  const rules = project.workers.slice(1, 5).map((w, i) => ({
    id: 'direction-' + i,
    from: project.workers[0].id,
    to: w.id,
    fromAccount: 'default',
    toAccount: 'default',
    note: 'Note ' + i,
    defer: true,
    includeResult: false,
  }))
  const p = { ...project, completionRules: rules }
  await page.setViewportSize({ width: 320, height: 568 })
  await show(p)
  const layer = button('Rules 4')
  const search = page.getByRole('searchbox', { name: 'Search rules' })
  const focused = (item) => item.and(page.locator(':focus')).waitFor()
  await layer.press('Space')
  await focused(search)
  await page.keyboard.insertText('Note 2')
  await page.keyboard.press('Tab')
  const filter = page.getByRole('combobox', { name: 'Filter rules' })
  await focused(filter)
  await show(p)
  await focused(filter)
  await page.keyboard.press('Shift+Tab')
  assert.equal(await search.inputValue(), 'Note 2')
  await page.keyboard.press('Escape')
  await focused(search)
  assert.equal(await search.inputValue(), '')
  await page.keyboard.press('Escape')
  await focused(layer)
  assert.ok(await search.isHidden())
  await show({ ...p, activityStale: true })
  await layer.press('Enter')
  await focused(layer)
  assert.ok(await button('Show connections').isVisible())
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
