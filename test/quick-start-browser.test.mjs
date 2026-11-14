// Real workspace bundle, offline Chromium and in-memory project snapshots.
import assert from 'node:assert/strict'
import test from 'node:test'
import { demo } from '../server/demo.mjs'
import { start } from './helpers/team-project.mjs'

async function checkGuide(guide) {
  await guide.waitFor()
  assert.deepEqual(
    await guide.getByRole('button').evaluateAll((buttons) =>
      buttons.flatMap((button) => {
        const box = button.getBoundingClientRect()
        const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return box.left >= 0 &&
          box.right <= innerWidth &&
          box.bottom <= innerHeight &&
          button.contains(target)
          ? []
          : [button.getAttribute('aria-label') || button.innerText]
      }),
    ),
    [],
  )
}

test('composer actions open the visual workflow and workspace settings without submitting the first draft', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, button, dialog, assignment, expected, form, actions, errors } = app
  const guide = form.getByRole('group', { name: 'Composer actions' })
  const show = button('More actions', form)
  await assignment.waitFor()
  assert.equal(await guide.count(), 0)
  assert.equal(await form.getByRole('heading').count(), 0)
  await show.press('Enter')
  await checkGuide(guide)
  await assignment.fill('Check the sign-in flow')
  await button('Add expected result').click()
  await expected.fill('Keyboard navigation works')
  await form.getByRole('checkbox', { name: 'Review result' }).check()
  await button('Visual workflow builder', guide).press('Enter')
  await dialog.getByRole('group', { name: 'Workflow canvas' }).waitFor()
  await button('Close', dialog).click()
  await button('Customize Relay', guide).press('Enter')
  await button('Close settings', dialog).waitFor()
  assert.equal(await button('Workspace', dialog).getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Escape')
  await show.press('Enter')
  assert.ok(await show.evaluate((el) => el === document.activeElement))
  await button('Map').click()
  await page.locator('.team-map').waitFor()
  assert.equal(await show.getAttribute('aria-expanded'), 'false')
  assert.equal(await button('Visual workflow builder', guide).count(), 0)
  await show.press('Enter')
  assert.equal(await assignment.inputValue(), 'Check the sign-in flow')
  assert.equal(await expected.inputValue(), 'Keyboard navigation works')
  assert.ok(await form.getByRole('checkbox', { name: 'Review result' }).isChecked())
  assert.ok(await button('Queue task', form).isEnabled())
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('phone quick start keeps the prompt and repository action reachable and dismisses Orbit independently', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, button, relay, assignment, form, shortcut, dialog, actions, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  await assignment.waitFor()
  await page.locator('.feed').waitFor({ state: 'hidden' })
  await page.evaluate(() => document.fonts.ready)
  const guide = page.getByRole('group', { name: 'Quick start' })
  const show = button('More actions', form)
  await show.tap()
  await checkGuide(form.getByRole('group', { name: 'Composer actions' }))
  await shortcut.tap()
  await dialog.getByRole('heading', { name: 'Preview · Build and review trio' }).waitFor()
  await button('Close', dialog).tap()
  assert.ok(await button('Team templates', form).isEnabled())
  await show.tap()
  assert.equal(await shortcut.count(), 0)
  assert.ok(await assignment.isEditable())

  await page.evaluate((snapshot) => window.publish(snapshot), { ...relay.snapshot(), projects: [demo()] })
  const connect = button('Try a connection')
  await connect.waitFor()
  await checkGuide(guide)
  await button('Visual workflow builder', guide).tap()
  await dialog.getByRole('group', { name: 'Workflow canvas' }).waitFor()
  await button('Close', dialog).tap()
  await button('Hide quick start').tap()
  await page.getByText('Demo agents are simulated.').waitFor()
  assert.ok(await button('Open a repository').isVisible())
  assert.equal(await connect.count(), 0)
  await button('Show quick start').tap()
  await connect.tap()
  await dialog.getByText('Review demo rule').waitFor()
  await button('Cancel', dialog).tap()
  await button('Review rule').waitFor()
  assert.ok(await button('Review rule').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await button('Close demo guide').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await connect.waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
