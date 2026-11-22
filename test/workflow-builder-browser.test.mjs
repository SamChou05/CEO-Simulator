// Real mission edits and dispatch to a paused in-memory coordinator. No provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

async function builder(t) {
  const app = await start(t)
  if (!app) return
  const { page, assignment, button, p, relay, all, map, errors } = app
  page.setDefaultTimeout(12000)
  await assignment.waitFor()
  p.workers = ['Mira', 'Atlas', 'June'].map((name, skin) => ({
    name,
    id: 'agent-' + skin,
    role: ['Builder', 'Reviewer', 'Researcher'][skin],
    skin,
    chat: [],
  }))
  await page.evaluate((snapshot) => window.publish(snapshot), relay.snapshot())
  await button('Map').click()
  await all.click()
  await button('Workflow builder', map).click()
  await page.locator('.wb').waitFor()
  t.after(() => assert.deepEqual(errors, []))
  const read = () =>
    page.evaluate((key) => JSON.parse(localStorage.getItem(key)), 'relay:missions:draft:' + p.id)
  const stage = (i) => page.locator('.wb-card').nth(i - 1)
  const move = async (a, b) => {
    const from = await a.boundingBox(),
      to = await b.boundingBox()
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
  }
  return { ...app, read, stage, move }
}

test('canvas uses the same reviewed draft for pointer and keyboard handoffs, undo and launch', async (t) => {
  const app = await builder(t)
  if (!app) return
  const { page, click, dialog, button, read, stage, move, p, actions, requests } = app
  await dialog.locator('[name=goal]').fill('Improve the workspace search')
  await click('Parallel research')
  assert.deepEqual(
    (await read()).steps.map((s) => s.deps.length),
    [0, 0, 2],
  )
  await click('Handoff 1 to 3')
  await click('Disconnect stages')
  assert.equal((await read()).steps[2].deps.length, 1)
  await move(button('Connect from stage 1'), stage(3))
  await page.getByLabel('Handoff details').waitFor()
  assert.equal((await read()).steps[2].deps.length, 2)
  await page.getByLabel('Require code in recipient checkout').check()
  const linked = await read()
  assert.deepEqual(linked.steps[2].codeDeps, [linked.steps[0].id])
  await click('Disconnect stages')
  const removed = await read()
  assert.deepEqual(removed.steps[2].codeDeps, [])
  await click('Undo stage edit')
  assert.deepEqual((await read()).steps, linked.steps)
  await click('Redo stage edit')
  assert.deepEqual((await read()).steps, removed.steps)
  await button('Connect from stage 1').press('Enter')
  await stage(3).press('Enter')
  assert.deepEqual((await read()).steps[2].deps, [linked.steps[1].id, linked.steps[0].id])
  await button('Connect from stage 3').press('Enter')
  await stage(1).press('Enter')
  await page.getByText('That handoff would create a cycle.').waitFor()
  await click('Back to stage')
  await stage(2).click()
  await button('Assign stage 2 to June').click()
  assert.equal((await read()).steps[1].worker, 'agent-2')
  await click('List')
  assert.equal(await dialog.locator('[name=worker]').inputValue(), 'agent-2')
  await click('Builder')
  assert.deepEqual(actions, [])
  const final = await read()
  await click('Launch mission')
  await page.locator('.wb').waitFor({ state: 'detached' })
  assert.equal(requests.length, 1)
  assert.deepEqual(requests[0].steps, final.steps)
  assert.equal(p.tasks.length, 3)
  assert.equal(p.tasks.filter((s) => s.deps.length === 2).length, 1)
})

test('geometry changes stay local, dropped owners create stages, phone layout fits', async (t) => {
  const app = await builder(t)
  if (!app) return
  const { page, click, button, read, stage, actions, dialog } = app
  await click('Build & review')
  const draft = await read()
  const box = await stage(1).boundingBox()
  await page.mouse.move(box.x + 40, box.y + 60)
  await page.mouse.down()
  await page.mouse.move(box.x + 80, box.y + 140, { steps: 6 })
  await page.mouse.up()
  assert.ok((await stage(1).boundingBox()).y > box.y + 25)
  await click('Arrange vertically')
  assert.ok((await stage(2).boundingBox()).y > (await stage(1).boundingBox()).y)
  await click('Arrange horizontally')
  assert.deepEqual(await read(), draft)
  await stage(1).click()
  await button('Assign stage 1 to June').dragTo(stage(2))
  assert.equal((await read()).steps[1].worker, 'agent-2')
  await button('Assign stage 2 to Atlas').dragTo(page.locator('.wb-view'), {
    targetPosition: { x: 26, y: 30 },
  })
  assert.equal((await read()).steps[2].worker, 'agent-1')
  assert.equal((await read()).steps[2].deps.length, 0)
  await page.setViewportSize({ width: 360, height: 740 })
  await click('Fit stages')
  await button('Connect from stage 1').tap()
  await stage(3).tap()
  assert.deepEqual((await read()).steps[2].deps, [draft.steps[0].id])
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await click('Back to stage')
  await dialog.locator('[name=title]').fill('Check the result')
  assert.deepEqual(actions, [])
})

test('canvas preferences persist without altering the plan or live team', async (t) => {
  const app = await builder(t)
  if (!app) return
  const { page, click, button, read, dialog, actions } = app
  await click('Review and revise')
  const review = page.getByRole('dialog', { name: 'Review and revise', exact: true })
  await button('Use 4 stages', review).click()
  await click('Fit stages')
  const draft = await read()
  assert.equal(draft.steps.length, 4)
  const line = page.locator('.wb-curve').first()
  const before = await line.getAttribute('d')
  await click('Canvas style')
  const styles = page.getByRole('dialog', { name: 'Canvas style', exact: true })
  await button('Mint canvas', styles).click()
  await button('Grid', styles).click()
  await button('Agent first', styles).click()
  await button('Elbows', styles).click()
  await styles.getByLabel('Show avatars').uncheck()
  await styles.getByLabel('Color by sender').uncheck()
  await button('Done', styles).click()
  await styles.waitFor({ state: 'hidden' })
  assert.notEqual(await line.getAttribute('d'), before)
  await click('List')
  await click('Builder')
  await dialog
    .locator('.wb-view[data-wb-grid=lines][data-map-tone=mint][data-owners=true][data-tinted=false]')
    .waitFor()
  assert.equal(await page.locator('.wb-person canvas').count(), 0)
  assert.deepEqual(await read(), draft)
  await click('Canvas style')
  await button('Match team map', styles).click()
  await page.keyboard.press('Escape')
  await styles.waitFor({ state: 'hidden' })
  await dialog.locator('.wb-view[data-wb-grid=dots]').waitFor()
  assert.deepEqual(actions, [])
})

test('a cancellation, an unchanged owner or an updated draft cannot accidentally apply a handoff', async (t) => {
  const app = await builder(t)
  if (!app) return
  const { page, p, click, read, button, stage, dialog, actions } = app
  await click('Build & review')
  const title = dialog.locator('[name=title]')
  await title.fill('Original')
  await stage(2).click()
  await stage(1).click()
  await title.fill('A later edit')
  await click('Undo stage edit')
  const before = await read()
  assert.equal(before.steps[0].title, 'Original')
  await click('Assign stage 1 to Mira')
  assert.deepEqual(await read(), before)
  assert.equal(await button('Redo stage edit').isEnabled(), true)
  const connect = button('Connect from stage 1')
  await connect.click()
  await title.focus()
  await page.keyboard.press('Escape')
  assert.equal(await connect.getAttribute('aria-pressed'), 'false')
  const port = await connect.boundingBox()
  await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2)
  await page.mouse.down()
  await page.mouse.move(port.x + 46, port.y + 20, { steps: 4 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await connect.getAttribute('aria-pressed'), 'false')
  await click('Handoff 1 to 2')
  await click('Disconnect stages')
  await connect.click()
  const updated = await read()
  updated.goal = 'Another tab changed the mission'
  updated.missionId = 'external'
  await page.evaluate(
    ([key, plan]) => {
      localStorage.setItem(key, JSON.stringify(plan))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    },
    ['relay:missions:draft:' + p.id, updated],
  )
  await button('Review updated plan').waitFor()
  await stage(2).click()
  assert.deepEqual(await read(), updated)
  assert.deepEqual(actions, [])
})
