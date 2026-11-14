// Offline production UI, paused coordinator and in-memory SQLite. No provider or Git process.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function setup(t, { separate = false, defaultReview = false } = {}) {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, button, click, assignment, dialog } = app
  await assignment.waitFor()
  p.defaultReview = defaultReview
  p.workers = ['Rio', 'Scout'].map((name, skin) => ({
    id: 'agent-' + skin,
    name,
    skin,
    role: skin ? 'Reviewer' : 'Developer',
    chat: [],
    ...(skin && separate ? { cwd: '/review', branch: 'review' } : {}),
  }))
  const publish = () => page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  await publish()
  await button('Project tools').click()
  await click('Missions')
  const goal = dialog.locator('[name=goal]')
  await goal.fill('Make the search box keyboard accessible')
  await dialog.locator('[name=turnLimit]').fill('8')
  const key = 'relay:missions:draft:' + p.id
  const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const preview = page.getByRole('dialog', { name: 'Review and revise', exact: true })
  const starter = button('Review and revise', page.getByRole('region', { name: 'Workflow templates' }))
  async function open() {
    await click('Templates')
    await starter.click()
    await preview.waitFor()
  }
  return { ...app, goal, read, preview, open, starter, publish }
}

function verify(steps, separate, rounds) {
  assert.equal(steps.length, rounds * 2 + 2)
  assert.equal(new Set(steps.map((s) => s.id)).size, steps.length)
  for (const [i, step] of steps.entries()) {
    const reviewing = i % 2 === 1
    const prior = i ? [steps[i - 1].id] : []
    assert.deepEqual(step.deps, prior)
    assert.deepEqual(step.codeDeps, reviewing && separate ? prior : [])
    assert.equal(step.worker, 'agent-' + (i % 2))
    if (reviewing) {
      assert.ok(step.review)
      assert.match(step.context, /without editing files|do not edit files/i)
    } else if (i) {
      assert.match(step.context, /no changes are needed/i)
      assert.match(step.expected, /each finding/i)
    }
  }
  assert.match(steps[1].title, /Independent review/)
  assert.equal(steps.at(-1).title, 'Final review')
}

test('one round keeps build details and the cap, previews without dispatch and launches editable stages once', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, actions, errors, requests, goal, dialog, click, button, open, preview, starter, read } =
    app
  await dialog.locator('[name=title]').fill('Add focus shortcuts')
  await dialog.locator('[name=files]').fill('src/search')
  await dialog.locator('[name=context]').fill('Keep existing shortcuts.')
  await dialog.getByLabel('Require my review before completion').check()
  const prior = await read()
  await open()
  await preview.getByLabel('Builder').selectOption('agent-1')
  assert.equal(await preview.getByLabel('Independent reviewer').inputValue(), 'agent-0')
  await page.keyboard.press('Escape')
  await starter.and(page.locator(':focus')).waitFor()
  assert.deepEqual(await read(), prior)
  await starter.press('Enter')
  await button('Use 4 stages', preview).press('Enter')
  await goal.and(page.locator(':focus')).waitFor()
  const draft = await read()
  assert.equal(draft.goal, prior.goal)
  assert.equal(draft.turnLimit, 8)
  assert.notEqual(draft.missionId, prior.missionId)
  verify(draft.steps, false, 1)
  assert.equal(draft.steps[0].title, 'Add focus shortcuts')
  assert.equal(draft.steps[0].context, 'Keep existing shortcuts.')
  assert.ok(draft.steps[0].review)
  assert.equal(draft.steps[2].review, false)
  assert.equal(draft.steps[2].files, 'src/search')
  await dialog.getByRole('button', { name: /Stage 3.*Revise from findings/ }).click()
  await dialog.locator('[name=expected]').fill('Show the keyboard test and explain each finding.')
  assert.deepEqual(actions, [])
  assert.equal(p.tasks.length, 0)
  await click('Launch mission')
  await button('Progress (1)').waitFor()
  assert.deepEqual(actions, ['launchMission'])
  verify(requests[0].steps, false, 1)
  assert.equal(requests[0].turnLimit, 8)
  assert.equal(p.tasks.length, 4)
  for (const [i, task] of p.tasks.entries()) {
    assert.deepEqual(task.deps, i ? [p.tasks[i - 1].id] : [])
    assert.equal(task.status, i ? 'waiting' : 'queued')
  }
  assert.match(p.tasks[2].expected, /keyboard test/)
  assert.deepEqual(errors, [])
})

test('two rounds on a phone preserve code gates only from the builder and make replacement explicit', async (t) => {
  const app = await setup(t, { separate: true, defaultReview: true })
  if (!app) return
  const { page, actions, errors, dialog, click, button, open, preview, starter, read } = app
  await click('Add stage')
  await dialog.locator('[name=title]').fill('Existing second stage')
  const prior = await read()
  await page.setViewportSize({ width: 320, height: 568 })
  await open()
  await button('2 rounds', preview).tap()
  await preview.getByText(/replaces all later stages/).waitFor()
  await preview.getByText(/verified commit/).waitFor()
  await preview.getByText('You approve every stage.').waitFor()
  assert.ok(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Cancel', preview).tap()
  assert.deepEqual(await read(), prior)
  await starter.tap()
  await button('2 rounds', preview).tap()
  await button('Replace stages', preview).tap()
  const draft = await read()
  verify(draft.steps, true, 2)
  assert.ok(draft.steps.every((step) => step.review))
  assert.ok(!draft.steps.some((s) => s.id === prior.steps[1].id))
  await dialog.getByRole('button', { name: /Stage 6.*Final review/ }).tap()
  const code = dialog.getByLabel('Require code from Stage 5')
  assert.ok(await code.isChecked())
  await code.uncheck()
  assert.deepEqual((await read()).steps[5].codeDeps, [])
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('a changed draft or a missing independent reviewer cannot silently replace a plan', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, actions, errors, button, open, preview, starter, publish, read } = app
  const prior = await read()
  await open()
  p.workers[1].archived = true
  await publish()
  await preview
    .getByRole('alert')
    .filter({ hasText: /two active agents/ })
    .waitFor()
  assert.ok(await button('Use 4 stages', preview).isDisabled())
  await button('Cancel', preview).click()
  assert.deepEqual(await read(), prior)
  p.workers[1].archived = false
  await publish()
  await starter.click()
  const newer = { ...prior, missionId: 'updated', goal: 'Changed in another tab' }
  await page.evaluate(
    ([id, draft]) => {
      const key = 'relay:missions:draft:' + id
      localStorage.setItem(key, JSON.stringify(draft))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    },
    [p.id, newer],
  )
  await preview
    .getByRole('alert')
    .filter({ hasText: /draft changed/ })
    .waitFor()
  assert.ok(await button('Use 4 stages', preview).isDisabled())
  assert.deepEqual(await read(), newer)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
