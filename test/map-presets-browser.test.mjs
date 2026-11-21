import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Customize map applies and undoes starting positions without changing zoom or agent work', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, load, button, errors } = app
  const positions = () =>
    page
      .locator('.team-map-node')
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((node) => [node.dataset.worker, { left: node.style.left, top: node.style.top }]),
        ),
      )
  const initial = await positions()
  await button('Zoom in').click()
  await button('Move Atlas').press('ArrowRight')
  const manual = await positions()
  assert.notDeepEqual(manual, initial)
  await button('Customize map').click()
  const undo = button('Undo arrangement')
  assert.ok(await undo.isEnabled())
  await button('Rows').press('Enter')
  const rows = await positions()
  assert.equal(rows.Atlas.top, rows.Nova.top)
  assert.notDeepEqual(rows, manual)
  await button('Lead first').click()
  const lead = await positions()
  assert.notDeepEqual(lead, rows)
  assert.equal(lead.Atlas.left, initial.Atlas.left)
  for (const name of ['Bolt', 'Pip', 'Nova', 'Fern'])
    assert.ok(parseFloat(lead.Atlas.top) < parseFloat(lead[name].top))
  await button('Pairs').click()
  const paired = await positions()
  assert.notDeepEqual(paired, lead)
  await undo.click()
  assert.deepEqual(await positions(), lead)
  await undo.click()
  assert.deepEqual(await positions(), rows)
  await button('Done').click()
  await button('Customize map').click()
  await undo.click()
  assert.deepEqual(await positions(), manual)
  await undo.click()
  assert.deepEqual(await positions(), initial)
  assert.ok(await undo.isDisabled())
  await button('Redo arrangement').click()
  assert.deepEqual(await positions(), manual)
  await button('Pairs').click()
  assert.ok(await button('Redo arrangement').isDisabled())
  await button('Done').click()
  assert.equal(await button('Reset zoom').textContent(), '110%')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  await load()
  assert.deepEqual(await positions(), paired)
  await show(project, 'audit')
  assert.equal(await button('Reset layout').count(), 0)
  await show()
  assert.deepEqual(await positions(), paired)
  await button('Move Atlas').press('ArrowLeft')
  assert.notDeepEqual(await positions(), paired)
  await button('Reset layout').click()
  assert.deepEqual(await positions(), initial)
  assert.deepEqual(errors, [])
})

test('compact arrangement controls explain missing options and fit narrow screens', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  project.workers.forEach((w) => (w.lead = false))
  project.messages = []
  project.tasks = []
  project.issues = []
  await show()
  await button('Customize map').tap()
  const dialog = page.getByRole('dialog', { name: 'Customize map' })
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth))
  assert.ok(await button('Lead first').isDisabled())
  assert.ok(await button('Pairs').isDisabled())
  await button('Rows').tap()
  await button('Undo arrangement').tap()
  await button('Done').tap()
  assert.equal(await button('Reset layout').count(), 0)
  assert.deepEqual(errors, [])
})

test('Flow snapshots the chosen layer, supports branch and cycle views, and persists the result after edits', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, load, button, errors } = app
  const rules = (arrows) =>
    arrows.map(([from, to], i) => ({
      id: 'rule' + i,
      from,
      to,
      fromAccount: 'default',
      toAccount: 'default',
      defer: false,
      includeResult: false,
      note: 'Check work',
    }))
  const task = (worker, deps = []) => ({
    id: worker,
    worker,
    deps,
    status: deps.length ? 'waiting' : 'queued',
    at: 10,
    title: 'Task for ' + worker,
  })
  project.workers = project.workers.slice(0, 4).map((w) => ({ ...w, run: undefined }))
  project.issues = []
  project.messages = []
  project.tasks = [task('Nova'), task('Atlas', ['Nova']), task('Bolt', ['Atlas']), task('Fern', ['Bolt'])]
  project.completionRules = rules([
    ['Bolt', 'Atlas'],
    ['Bolt', 'Fern'],
    ['Fern', 'Nova'],
    ['Atlas', 'Nova'],
  ])
  await show()
  const placement = () =>
    page
      .locator('.team-map-node')
      .evaluateAll((nodes) =>
        Object.fromEntries(
          nodes.map((n) => [n.dataset.worker, { x: parseFloat(n.style.left), y: parseFloat(n.style.top) }]),
        ),
      )
  const choose = async () => {
    await button('Customize map').click()
    await button('Flow').press('Enter')
    await button('Done').click()
  }
  await button('Rules 4').click()
  await button('Zoom in').click()
  const start = await placement()
  await choose()
  const fork = await placement()
  assert.ok(fork.Bolt.y < fork.Atlas.y && fork.Atlas.y === fork.Fern.y && fork.Fern.y < fork.Nova.y)
  assert.equal(fork.Bolt.x, fork.Nova.x)
  assert.equal(await button('Reset zoom').textContent(), '110%')
  assert.equal(await page.locator('.team-map-link').count(), 4)
  await button('Customize map').click()
  await button('Undo arrangement').click()
  assert.deepEqual(await placement(), start)
  await button('Redo arrangement').click()
  assert.deepEqual(await placement(), fork)
  await button('Done').click()

  project.completionRules = rules([
    ['Nova', 'Atlas'],
    ['Atlas', 'Bolt'],
    ['Bolt', 'Fern'],
    ['Fern', 'Atlas'],
  ])
  await show()
  assert.deepEqual(await placement(), fork)
  await load()
  assert.deepEqual(await placement(), fork)
  await button('Work').click()
  assert.deepEqual(await placement(), fork)
  await choose()
  const work = await placement()
  assert.ok(work.Nova.y < work.Atlas.y && work.Atlas.y < work.Bolt.y && work.Bolt.y < work.Fern.y)
  await button('Messages').click()
  await button('Customize map').click()
  assert.ok(await button('Flow').isDisabled())
  await button('Done').click()

  await button('Rules 4').click()
  // A tall desktop puts generous margins above and below this cycle.
  // Neither a resize nor Fit should collapse it into the automatic grid.
  await choose()
  const desktopCycle = await placement()
  assert.ok(desktopCycle.Nova.y < desktopCycle.Atlas.y)
  assert.equal(desktopCycle.Atlas.y, desktopCycle.Bolt.y)
  assert.equal(desktopCycle.Bolt.y, desktopCycle.Fern.y)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.waitForFunction(() => document.querySelector('.team-map-stage').offsetWidth < 600)
  const resized = await placement()
  assert.ok(resized.Nova.y < resized.Atlas.y)
  assert.equal(resized.Atlas.y, resized.Bolt.y)
  assert.equal(resized.Bolt.y, resized.Fern.y)
  await button('Reset layout').tap()
  await button('Customize map').tap()
  await button('Flow').tap()
  await button('Done').tap()
  const cycle = await placement()
  assert.deepEqual(cycle, resized)
  assert.ok(cycle.Nova.y < cycle.Atlas.y)
  assert.equal(cycle.Atlas.y, cycle.Bolt.y)
  assert.equal(cycle.Bolt.y, cycle.Fern.y)
  const canvas = page.getByRole('region', { name: 'Map canvas' })
  assert.ok(await canvas.evaluate((el) => el.scrollWidth > el.clientWidth))
  await button('Fit to view').tap()
  assert.ok(
    await canvas.evaluate((el) => {
      const view = el.getBoundingClientRect()
      return Array.from(el.querySelectorAll('.team-map-node')).every((node) => {
        const box = node.getBoundingClientRect()
        return (
          box.top >= view.top && box.bottom <= view.bottom && box.left >= view.left && box.right <= view.right
        )
      })
    }),
  )
  await button('Move Atlas').press('Shift+ArrowRight')
  const adjusted = await placement()
  assert.notDeepEqual(adjusted, cycle)
  await load()
  assert.deepEqual(await placement(), adjusted)
  assert.equal(await button('Fit to view').getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
