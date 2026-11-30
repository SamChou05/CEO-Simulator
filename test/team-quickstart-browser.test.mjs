import assert from 'node:assert/strict'
import test from 'node:test'
import { id } from '../server/store.mjs'
import { start } from './helpers/team-project.mjs'

test('preview a trio from an empty checkout and open its reviewed connections on the full Map', async (t) => {
  const fixture = await start(t)
  if (!fixture) return
  const {
    page,
    p,
    relay,
    errors,
    actions,
    desktop,
    dialog,
    click,
    button,
    assignment,
    expected,
    shortcut,
    form,
    map,
    all,
  } = fixture
  const widths = [desktop, { width: 390, height: 844 }, { width: 320, height: 568 }]
  async function fit(controls) {
    for (const viewport of widths) {
      await page.setViewportSize(viewport)
      // React removes the desktop activity pane on the next resize event.
      if (viewport.width < 400) await page.locator('.feed').waitFor({ state: 'hidden' })
      for (const control of controls) {
        const box = await control.boundingBox()
        assert.ok(
          box &&
            box.x >= 0 &&
            box.y >= 0 &&
            box.x + box.width <= viewport.width + 1 &&
            box.y + box.height <= viewport.height + 1,
          'fits ' + viewport.width,
        )
      }
    }
  }
  await button('More actions', form).click()
  await shortcut.waitFor()
  await page.evaluate(() => document.fonts.ready)
  await fit([
    shortcut,
    button('Team templates', form),
    button('Add agent', form),
    button('Find Codex threads', form),
  ])
  await assignment.fill('Update the password reset form.')
  await button('Add expected result').click()
  await expected.fill('Show an error on empty input.')
  await form.getByRole('checkbox', { name: 'Review result' }).check()
  await shortcut.press('Enter')
  await dialog.getByRole('heading', { name: 'Preview · Build and review trio' }).waitFor()
  assert.equal(await button('Open Map', dialog).count(), 0)
  assert.equal(await button('Review rule', dialog).count(), 0)
  await click('Back to presets')
  await dialog.getByRole('heading', { name: 'Build and review trio' }).waitFor()
  await click('Close')
  await button('Team templates', form).click()
  await dialog.getByRole('heading', { name: 'Roles & teams' }).waitFor()
  await click('Close')
  assert.equal(await assignment.inputValue(), 'Update the password reset form.')
  assert.equal(await expected.inputValue(), 'Show an error on empty input.')
  await shortcut.click()
  await button('Create 3 agents', dialog).waitFor()
  assert.deepEqual(actions, [])
  await button('Create 3 agents', dialog).press('Enter')
  const review = button('Review rule', dialog)
  const primary = dialog.locator('button.rd-primary')
  await review.waitFor()
  await dialog.getByText(/skip it with Open Map/).waitFor()
  assert.equal(await primary.innerText(), 'Review rule')
  assert.equal(await review.evaluate((el) => el.matches(':focus')), true)
  await fit([review, button('Back to presets', dialog), button('Done', dialog), button('Open Map', dialog)])
  await page.keyboard.press('Enter')
  await dialog.getByRole('heading', { name: 'Review template rule' }).waitFor()
  await page.keyboard.press('Escape')
  await review.waitFor()
  assert.equal(await review.evaluate((el) => el.matches(':focus')), true)
  await page.keyboard.press('Enter')
  await dialog.getByRole('heading', { name: 'Review template rule' }).waitFor()
  assert.deepEqual(actions, ['worker', 'worker', 'worker'])
  assert.equal(p.completionRules, undefined)
  await click('Save rule')
  await dialog.getByText('Rule active').waitFor()
  assert.equal(await primary.innerText(), 'Open Map')
  assert.equal(await primary.evaluate((el) => el.matches(':focus')), true)
  await page.keyboard.press('Enter')
  await dialog.waitFor({ state: 'hidden' })
  await map.locator('.team-map-link').waitFor()
  assert.equal(await all.getAttribute('aria-pressed'), 'true')
  assert.equal(await map.locator('.team-map-node').count(), 3)
  assert.match(await map.locator('.team-map-link').getAttribute('aria-label'), /Rio.*Scout/)
  assert.equal(await assignment.inputValue(), 'Update the password reset form.')
  assert.equal(await expected.inputValue(), 'Show an error on empty input.')
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule'])
  assert.equal(p.tasks.length, 0)
  assert.equal(p.messages.length, 0)

  // The first prompt can become an ordinary task without retyping or
  // submitting it. Closing the review keeps the original intact.
  const useDraft = button('Use in new task')
  await useDraft.tap()
  const field = (name) => dialog.locator('[name=' + name + ']')
  const picker = dialog.getByRole('combobox', { name: 'Assign to' })
  assert.equal(await field('title').inputValue(), 'Update the password reset form.')
  assert.equal(await field('expected').inputValue(), 'Show an error on empty input.')
  assert.equal(await field('review').isChecked(), true)
  assert.equal(await picker.inputValue(), p.workers.find((w) => w.name === 'Luna').id)
  await click('Close')
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await assignment.inputValue(), 'Update the password reset form.')
  assert.equal(p.tasks.length, 0)

  // An existing mission and saved selection must not hide a newly created team.
  await page.setViewportSize(desktop)
  await button('Messages', map).click()
  await button('Focus Luna', map).click()
  const at = Date.now()
  const task = {
    id: id(),
    worker: p.workers.find((w) => w.name === 'Luna').id,
    title: 'Plan',
    at,
    status: 'completed',
    deps: [],
  }
  const mission = { id: id(), goal: 'Release', at, steps: [{ id: 'plan', task: task.id }] }
  p.tasks.push(task)
  p.missions = [mission]
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  const filter = page.getByRole('combobox', { name: 'Mission filter' })
  await filter.selectOption(mission.id)
  await button('Clear mission filter').waitFor()
  await button('Project tools').click()
  await click('Team templates')
  await dialog.getByTitle('Build and review trio').click()
  await click('Preview')
  await click('Skip Luna 2')
  await click('Create 2 agents')
  await button('Review rule', dialog).waitFor()
  await click('Open Map')
  await dialog.waitFor({ state: 'hidden' })
  await map.locator('.team-map-link').waitFor()
  assert.equal(await filter.inputValue(), '')
  assert.equal(await all.getAttribute('aria-pressed'), 'true')
  assert.equal(await map.locator('.team-map-node').count(), 5)
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'completionRule', 'worker', 'worker'])
  assert.equal(p.completionRules.length, 1)
  assert.equal(p.tasks.length, 1)
  assert.equal(p.messages.length, 0)

  const rio = p.workers.find((w) => w.name === 'Rio')
  await useDraft.click()
  await picker.selectOption(rio.id)
  await field('title').fill('Update the password reset form.\nAdd a regression test.')
  await click('Assign task')
  await dialog.waitFor({ state: 'hidden' })
  await assignment.waitFor({ state: 'hidden' })
  assert.equal(p.tasks.length, 2)
  const sent = p.tasks.find((item) => item.worker === rio.id)
  assert.equal(sent.title, 'Update the password reset form.\nAdd a regression test.')
  assert.equal(sent.expected, 'Show an error on empty input.')
  assert.equal(sent.review, true)
  assert.equal(actions.filter((type) => type === 'task').length, 1)
  assert.deepEqual(errors, [])
})

test('a skipped recipient leaves Open Map primary and a partial creation keeps a deliberate focus move', async (t) => {
  const fixture = await start(t)
  if (!fixture) return
  const { page, button, dialog, click, shortcut, p, errors, actions } = fixture
  const primary = dialog.locator('button.rd-primary')
  await button('More actions').click()
  await shortcut.click()
  await click('Skip Scout')
  await click('Create 2 agents')
  await button('Open Map', dialog).waitFor()
  assert.equal(await primary.innerText(), 'Open Map')
  assert.equal(await primary.evaluate((el) => el.matches(':focus')), true)
  assert.equal(await button('Review rule', dialog).count(), 0)
  await click('Back to presets')
  await click('Preview')
  await click('Skip Luna 2')
  // Simulate an explicit failure before the second agent reaches the coordinator.
  const finish = Promise.withResolvers()
  let attempts = 0
  await page.route('**/api/action', async (route) => {
    if (route.request().postDataJSON().name !== 'Scout') return route.fallback()
    if (++attempts === 1)
      return route.fulfill({ status: 400, json: { error: 'Setup failed before creation.' } })
    await finish.promise
    return route.fallback()
  })
  await click('Create 2 agents')
  await button('Retry remaining', dialog).waitFor()
  assert.equal(await primary.innerText(), 'Retry remaining')
  assert.equal(await button('Review rule', dialog).count(), 0)
  assert.equal(await button('Open Map', dialog).count(), 0)
  await click('Retry remaining')
  await button('Creating…', dialog).waitFor()
  const close = button('Close', dialog)
  await close.focus()
  finish.resolve()
  await button('Review rule', dialog).waitFor()
  assert.equal(await primary.innerText(), 'Review rule')
  assert.equal(await close.evaluate((el) => el.matches(':focus')), true)
  await click('Open Map')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, ['worker', 'worker', 'worker', 'worker'])
  assert.deepEqual(p.workers.map((w) => w.name).sort(), ['Luna', 'Rio', 'Rio 2', 'Scout'])
  assert.equal(p.completionRules, undefined)
  assert.equal(p.messages.length + p.tasks.length, 0)
  assert.deepEqual(errors, [])
})

function addOwner(p) {
  p.workers = [{ id: 'worker', name: 'Sage', skin: 0, role: 'Developer', lead: false, chat: [] }]
}

for (const edit of [false, true])
  test(
    edit
      ? 'a delayed task receipt leaves a newer first prompt intact'
      : 'a first prompt keeps its request across reopen',
    { timeout: 45000 },
    async (t) => {
      const fixture = await start(t)
      if (!fixture) return
      const { page, p, relay, errors, requests, control, dialog, click, button, assignment } = fixture
      const publish = (snapshot = relay.snapshot()) => page.evaluate((s) => window.publish(s), snapshot)
      await assignment.fill('Review checkout')
      addOwner(p)
      const use = button('Use in new task')
      const stale = relay.snapshot()
      stale.projects[0].activityStale = true
      await publish(stale)
      await page.locator('.first-recovery').waitFor()
      assert.equal(await use.count(), 0)
      const duplicate = relay.snapshot()
      duplicate.projects[0].workers.push({ ...duplicate.projects[0].workers[0] })
      await publish(duplicate)
      assert.equal(await use.count(), 0)
      await publish()
      await use.click()
      control.delay = Promise.withResolvers()
      control.started = Promise.withResolvers()
      await click('Assign task')
      await control.started.promise
      await click('Close')
      await dialog.waitFor({ state: 'hidden' })
      if (edit) {
        await assignment.fill('Different goal')
      } else {
        await use.click()
        await click('Assign task')
        await dialog.waitFor({ state: 'hidden' })
        assert.equal(requests.length, 2)
        assert.equal(requests[0].key, requests[1].key)
        assert.equal(p.tasks.length, 1)
        assert.equal(await assignment.count(), 0)
      }
      const refreshed = page.waitForResponse('**/api/state')
      control.delay.resolve()
      await refreshed
      if (edit) {
        await page.waitForFunction(
          () => document.querySelector('.first-recovery textarea')?.value === 'Different goal',
        )
        await page.evaluate(
          () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
        )
        assert.equal(await assignment.inputValue(), 'Different goal')
      }
      assert.equal(p.tasks.length, 1)
      assert.deepEqual(errors, [])
    },
  )

test('a restored unconfirmed first request cannot be converted to a second task', async (t) => {
  const fixture = await start(t, true)
  if (!fixture) return
  const { page, p, relay, errors, actions, button, assignment } = fixture
  await button('Retry').waitFor()
  addOwner(p)
  await page.evaluate((s) => window.publish(s), relay.snapshot())
  await page.getByText(/Delivery unconfirmed. Check Tasks/).waitFor()
  assert.equal(await button('Use in new task').count(), 0)
  assert.equal(await assignment.isEditable(), false)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
