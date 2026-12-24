// Offline production workspace with synthetic projects and no provider calls.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

async function setup(t) {
  const app = await chatProject(t, ({ p }) => {
    p.tasks = p.workers.slice(0, 4).map(({ id }, index) => ({
      id: 'job' + index,
      title: 'Private work ' + index,
      status: 'queued',
      deps: [],
      at: 10,
      worker: id,
    }))
    p.missions = [
      {
        id: 'launch',
        at: 10,
        goal: 'Release',
        steps: p.tasks.slice(1).map(({ id }, index) => ({ id: 'step' + index, task: id })),
      },
    ]
    p.messages = [
      {
        id: 'private-id',
        kind: 'message',
        from: 'peer-111111',
        to: 'peer-222222',
        text: 'Confidential message',
        at: 11,
        state: 'sent',
      },
    ]
  })
  if (!app) return
  const { page, button, errors, actions } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const group = control('Show all agents')
  const ids = () =>
    map.locator('.team-map-node').evaluateAll((list) => list.map((el) => el.dataset.worker).sort())
  const settings = async () => {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
  }
  const include = page.getByRole('checkbox', { name: /Include Map group/ })
  const name = page.getByLabel('Layout name', { exact: true })
  const layouts = page.getByRole('region', { name: 'Saved layouts' })
  const save = async (title, withGroup = false) => {
    if (withGroup) await include.check()
    await name.fill(title)
    await name.press('Enter')
    await button('Edit layout ' + title).waitFor()
  }
  const select = async () => {
    await map.getByRole('button', { name: /^Find agent/ }).click()
    await page.getByRole('searchbox', { name: /^Search .*agents/ }).fill('Morgan')
    await button('Show 2 matches').click()
    await group.waitFor()
  }
  const restore = async (title) => {
    await settings()
    await button('Restore layout ' + title).click()
    await name.waitFor({ state: 'hidden' })
  }
  const read = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:workspace-layouts:v1')))
  await map.waitFor()
  return { ...app, control, group, ids, settings, include, name, layouts, save, select, restore, read }
}

test('group capture is optional, restores exact IDs, and keeps group and full Map zoom separate', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, publish, button, control, group, ids, include, layouts, save, select, restore, read } = app
  await control('Move Ari').press('ArrowRight')
  await control('Reset layout').waitFor()
  await control('Zoom in').click()
  await control('Messages').click()
  await select()
  await control('Zoom out').click()
  await control('Customize map').click()
  await page
    .getByRole('dialog', { name: 'Customize map' })
    .getByRole('button', { name: 'Layouts', exact: true })
    .click()
  assert.ok(!(await include.isChecked()))
  await save('All hands')
  await save('Review room', true)
  assert.ok(!(await include.isChecked()))
  assert.match(await layouts.innerText(), /Group of 2 agents/)
  const [focused, all] = await read()
  assert.deepEqual(focused.map.view.group, { ids: ['peer-111111', 'peer-222222'], zoom: 90 })
  assert.equal(focused.map.zoom, 110)
  assert.equal(focused.map.view.layer, 'Messages')
  assert.equal(all.map.view.group, undefined)
  assert.deepEqual(all.map.positions, focused.map.positions)
  assert.doesNotMatch(JSON.stringify(focused), /Morgan|Private work|Confidential|private-id/)
  await button('Close settings').click()
  await group.click()
  await control('Reset zoom').click()
  await control('Reset layout').click()
  await control('Work').click()
  await restore('Review room')
  await group.waitFor()
  assert.deepEqual(await ids(), focused.map.view.group.ids)
  assert.equal(await control('Reset zoom').innerText(), '90%')
  await control('Reset zoom').click()
  await group.click()
  assert.equal(await control('Reset zoom').innerText(), '110%')
  await control('Reset layout').waitFor()
  p.workers[2].name = 'Remy'
  p.workers.push({ ...p.workers[2], name: 'Morgan', id: 'new' })
  await publish()
  await restore('Review room')
  await group.waitFor()
  assert.deepEqual(await ids(), focused.map.view.group.ids)
  assert.equal(await control('Reset zoom').innerText(), '90%')
  await restore('All hands')
  await group.waitFor({ state: 'hidden' })
  assert.equal((await ids()).length, 6)
  assert.equal(await control('Reset zoom').innerText(), '110%')
})

test('Undo starter returns to the same temporary group. Missing records never widen it', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, publish, button, control, group, ids, settings, save, select, restore } = app
  await select()
  await control('Fit to view').click()
  await settings()
  await save('Pair', true)
  await button('Use Team canvas').click()
  await group.waitFor({ state: 'hidden' })
  await settings()
  await button('Undo Team canvas').click()
  await group.waitFor()
  assert.equal(await control('Fit to view').getAttribute('aria-pressed'), 'true')
  await settings()
  await button('Use Code review').click()
  await group.waitFor({ state: 'hidden' })
  await settings()
  await button('Undo Code review').click()
  await group.waitFor()
  assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
  await group.click()
  p.workers.push({ ...p.workers[2], archived: true })
  await publish()
  await restore('Pair')
  await page.getByText(/1 unavailable/).waitFor()
  assert.deepEqual(await ids(), ['peer-222222'])
  p.workers[3].archived = true
  await publish()
  await page.getByText('No selected agents available').waitFor()
  assert.deepEqual(await ids(), [])
  await group.click()
  assert.ok((await ids()).includes('a'))
})

test('mission groups stay with their launch. Rename keeps the selection and replacement is explicit', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, publish, button, group, ids, settings, layouts, name, save, select, restore, read } = app
  const filter = page.getByLabel('Mission filter', { exact: true })
  await filter.selectOption('launch')
  await select()
  await settings()
  await page.setViewportSize({ width: 320, height: 568 })
  await save('Release', true)
  await button('Edit layout Release').click()
  assert.match(await layouts.innerText(), /Map group of 2 agents/)
  await name.fill('Launch')
  await name.press('Enter')
  assert.ok(await layouts.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button('Close settings').click()
  await page.setViewportSize({ width: 1320, height: 820 })
  await filter.selectOption('')
  await group.waitFor({ state: 'hidden' })
  await settings()
  assert.ok(await button('Restore layout Launch').isDisabled())
  await button('Close settings').click()
  await filter.selectOption('launch')
  await restore('Launch')
  await group.waitFor()
  assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
  p.missions[0].at++
  await publish()
  await group.waitFor({ state: 'hidden' })
  await settings()
  assert.ok(await button('Restore layout Launch').isDisabled())
  await button('Edit layout Launch').click()
  await layouts.getByRole('checkbox', { name: /Replace the saved view/ }).check()
  await layouts.getByText(/removes the saved Map group/).waitFor()
  await button('Replace layout').click()
  assert.equal((await read())[0].map.view.group, undefined)
})

test('Quick search identifies grouped layouts and never applies an invalid or out-of-scope group', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, settings, select, save, read, layouts, button, group, ids } = app
  await select()
  await settings()
  await save('Planning corner', true)
  const [row] = await read()
  const variants = [
    { ids: [], zoom: 100 },
    { ids: ['a', 'a'], zoom: 100 },
    { ids: ['a', ''], zoom: 100 },
    { ids: ['a', 's'], zoom: 2000 },
    { ids: ['a'], zoom: 100, text: 'private' },
  ].map((group, i) => ({
    ...row,
    name: 'Malformed ' + i,
    id: 'bad-' + i,
    map: { ...row.map, view: { ...row.map.view, group } },
  }))
  await page.evaluate(
    (rows) => {
      const key = 'relay:workspace-layouts:v1'
      localStorage.setItem(key, JSON.stringify(rows))
      window.dispatchEvent(new StorageEvent('storage', { key }))
    },
    [
      ...variants,
      row,
      {
        ...row,
        name: 'Other project',
        id: 'other',
        map: { ...row.map, key: 'relay:map:v1:["other",false,null]' },
      },
    ],
  )
  await button('Restore layout Other project').waitFor()
  assert.doesNotMatch(await layouts.innerText(), /Malformed/)
  await button('Close settings').click()
  await group.click()
  await page.keyboard.press('ControlOrMeta+k')
  const quick = async (name) => {
    const input = page.getByRole('combobox', { name: 'Search workspace' })
    await input.fill(name)
    await page.getByRole('option', { name: /Saved layout.*Group of 2 agents/ }).waitFor()
    await input.press('Enter')
  }
  await quick('Other project')
  await page.getByText(/Open the original project and mission filter/).waitFor()
  assert.equal((await ids()).length, 5)
  await quick('Planning corner')
  await group.waitFor()
  assert.deepEqual(await ids(), row.map.view.group.ids)
})

test('Message flow keeps the focused group and Undo restores the filter, zoom and look without losing later appearance edits', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, control, group, ids, settings, select } = app
  const style = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:map-appearance:v1')))
  await control('Messages').click()
  await select()
  await control('Zoom out').click()
  const filter = page.getByLabel('Filter messages', { exact: true })
  await filter.selectOption('Questions')
  assert.equal(await page.locator('.map-card-exchange').count(), 0)
  await settings()
  await button('Use Message flow').click()
  await page.locator('.map-card-exchange').first().waitFor()
  await group.waitFor()
  assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
  assert.equal(await filter.inputValue(), 'All')
  assert.equal(await control('Fit to view').getAttribute('aria-pressed'), 'true')
  const look = await style()
  assert.equal(look.heading, 'exchange')
  assert.equal(look.previews, true)
  assert.equal(look.messageColor, 'sender')
  assert.equal(look.focusConnections, false)
  assert.equal(look.collapsed, false)
  await control('Customize map').click()
  await button('Sand canvas').click()
  await button('Done').click()
  await settings()
  await button('Undo Message flow').click()
  await group.waitFor()
  assert.equal(await filter.inputValue(), 'Questions')
  assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
  assert.equal(await control('Reset zoom').innerText(), '90%')
  assert.equal(await page.locator('.map-card-exchange').count(), 0)
  const restored = await style()
  assert.equal(restored.heading, 'task')
  assert.equal(restored.messageColor, 'type')
  assert.equal(restored.previews, false)
  assert.equal(restored.tone, 'sand')
})

test('Blocker watch and Pending messages stay in the selected group and Undo restores the original view', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, control, group, ids, settings, select } = app
  const style = () => page.evaluate(() => JSON.parse(localStorage.getItem('relay:map-appearance:v1')))
  await control('Messages').click()
  await select()
  await control('Zoom out').click()
  const filter = page.getByLabel('Filter messages', { exact: true })
  await filter.selectOption('Questions')
  for (const name of ['Blocker watch', 'Pending messages']) {
    await settings()
    await button('Use ' + name).click()
    await group.waitFor()
    assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
    assert.equal(await control('Fit to view').getAttribute('aria-pressed'), 'true')
    const look = await style()
    assert.equal(look.collapsed, false)
    if (name === 'Blocker watch') {
      assert.equal(await control('All').getAttribute('aria-pressed'), 'true')
      assert.equal(look.priorityLines, true)
      assert.equal(look.compact, true)
    } else {
      assert.equal(await filter.inputValue(), 'Pending')
      assert.equal(look.heading, 'exchange')
      assert.equal(look.priorityLines, false)
    }
    await page.locator('.team-map-link').first().waitFor()
    await settings()
    await button('Undo ' + name).click()
    await group.waitFor()
    assert.equal(await filter.inputValue(), 'Questions')
    assert.equal(await control('Reset zoom').innerText(), '90%')
    assert.equal((await style()).priorityLines, false)
    assert.deepEqual(await ids(), ['peer-111111', 'peer-222222'])
  }
})
