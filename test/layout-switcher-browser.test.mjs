// Production workspace in offline Chromium. Only synthetic projects and layouts.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:workspace-layouts:v1'
const focused = (item) => item.evaluate((el) => document.activeElement === el)
async function setup(t) {
  const app = await chatProject(t)
  if (!app) return
  const { page, button, errors, actions } = app
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  const header = page.locator('main > header')
  await header.waitFor()
  const trigger = button('Switch layouts')
  assert.equal(await trigger.count(), 0)
  const menu = page.getByRole('dialog', { name: 'Saved layouts' })
  const name = page.getByRole('textbox', { name: 'Layout name' })
  async function save(title, group = false) {
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').click()
    if (group) await page.getByRole('checkbox', { name: /Include Map group/ }).check()
    await name.fill(title)
    await name.press('Enter')
    await button('Edit layout ' + title).waitFor()
    await button('Close settings').click()
    await trigger.waitFor()
  }
  const read = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key)), key)
  const publish = (rows) =>
    page.evaluate(
      ([key, rows]) => {
        localStorage.setItem(key, JSON.stringify(rows))
        window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      [key, rows],
    )
  const restore = (title) => button('Restore layout ' + title)
  return { ...app, header, trigger, menu, name, save, read, publishLibrary: publish, restore }
}

async function fits(header, menu) {
  assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  assert.ok(
    await menu.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return (
        box.x >= 0 &&
        box.right <= innerWidth &&
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        el.scrollWidth <= el.clientWidth + 1
      )
    }),
  )
}

test('switch a filtered Map with the keyboard, then manage saved layouts on a phone', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, header, button, trigger, menu, name, save, restore } = app
  const map = page.locator('.team-map')
  await save('All agents')
  const messages = map.getByRole('button', { name: 'Messages', exact: true })
  await messages.click()
  await map.getByRole('button', { name: /^Find agent/ }).click()
  await page.getByRole('searchbox', { name: /^Search .*agents/ }).fill('Morgan')
  await button('Show 2 matches').click()
  const clear = map.getByRole('button', { name: 'Show all agents' })
  await clear.waitFor()
  await save('Review pair', true)
  await clear.click()
  await map.getByRole('button', { name: 'Work', exact: true }).click()
  const pair = restore('Review pair')
  await trigger.press('Enter')
  await pair.waitFor()
  assert.ok(await focused(pair))
  assert.match(await pair.innerText(), /Map · All messages · Group of 2 agents/)
  await pair.press('ArrowDown')
  assert.ok(await focused(restore('All agents')))
  await page.keyboard.press('End')
  assert.ok(await focused(button('Manage layouts')))
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await focused(trigger))
  await trigger.press('Space')
  // Repeat the cancel/reopen before the browser dispatches the queued close
  // event. The new dialog must still own focus after that event is delivered.
  await menu.evaluate(async (dialog) => {
    const trigger = dialog.previousElementSibling
    dialog.requestClose()
    trigger.click()
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
  assert.ok(await focused(pair))
  await pair.press('Enter')
  await clear.waitFor()
  assert.equal(await messages.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(
    await map.locator('.team-map-node').evaluateAll((nodes) => nodes.map((n) => n.dataset.worker).sort()),
    ['peer-111111', 'peer-222222'],
  )
  await page.setViewportSize({ width: 320, height: 568 })
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  async function tap(target) {
    const { x, y, width, height } = await target.boundingBox()
    await session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: x + width / 2, y: y + height / 2 }],
    })
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await tap(trigger)
  await menu.waitFor()
  await fits(header, menu)
  await tap(restore('All agents'))
  await clear.waitFor({ state: 'hidden' })
  assert.equal(await map.locator('.team-map-node').count(), 5)
  await tap(trigger)
  await tap(button('Manage layouts'))
  await name.waitFor()
  assert.ok(await focused(name))
  await button('Close settings').click()
  await trigger.waitFor()
  assert.ok(await focused(trigger))
})

test('layouts preserve unsent docked chat and finding drafts in a narrow desktop workspace', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, trigger, menu, save, restore, header } = app
  await save('Map room')
  await header.getByRole('button', { name: 'List', exact: true }).click()
  await save('Review list')
  await header.getByRole('button', { name: 'Map', exact: true }).click()
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Do not send this message')
  const initial = await draft.elementHandle()
  for (const width of [1120, 1240, 1320, 1440]) {
    await page.setViewportSize({ width, height: 720 })
    await trigger.click()
    await menu.waitFor()
    await fits(header, menu)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'hidden' })
    assert.ok(await focused(trigger))
    assert.ok(await draft.isVisible())
  }
  await trigger.click()
  await restore('Review list').click()
  await page.locator('.team-map').waitFor({ state: 'hidden' })
  assert.ok(await draft.evaluate((el, node) => el === node, initial))
  assert.equal(await draft.inputValue(), 'Do not send this message')
  await page.keyboard.press('Escape')
  await page.keyboard.press('ControlOrMeta+Shift+b')
  await page.getByTitle('Add finding').click()
  const finding = page.getByPlaceholder('Keep a concise, reusable finding…')
  await finding.fill('Private unsaved finding')
  await trigger.click()
  await restore('Map room').click()
  assert.equal(await finding.inputValue(), 'Private unsaved finding')
  assert.equal(
    await header.getByRole('button', { name: 'Map', exact: true }).getAttribute('aria-pressed'),
    'true',
  )
  await trigger.click()
  await button('Manage layouts').click()
  await button('Close settings').click()
  assert.equal(await finding.inputValue(), 'Private unsaved finding')
})

test('a stale or out-of-scope layout cannot replace the canvas, including before a storage event', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, trigger, menu, save, restore, read, publishLibrary, button, header } = app
  await save('Work room')
  const [layout] = await read()
  const other = {
    ...layout,
    id: 'other',
    name: 'Mission review',
    map: { ...layout.map, key: 'other', view: { layer: 'Rules', group: { ids: ['a', 's'], zoom: 100 } } },
  }
  await publishLibrary([other, layout])
  await trigger.click()
  const locked = restore('Mission review')
  assert.ok(await locked.isDisabled())
  assert.match(await locked.innerText(), /original project and mission/)
  assert.ok(await focused(restore('Work room')))
  await publishLibrary([other, { ...layout, name: 'Renamed', page: 'list', map: undefined }])
  await menu.waitFor({ state: 'hidden' })
  assert.ok(await focused(trigger))
  await trigger.click()
  assert.equal(await restore('Work room').count(), 0)
  const changed = restore('Renamed')
  await changed.evaluate((el, key) => {
    localStorage.setItem(key, '[]')
    el.click()
  }, key)
  await trigger.waitFor({ state: 'hidden' })
  assert.ok(await focused(button('Project tools')))
  assert.ok(await page.locator('.team-map').isVisible())
  await publishLibrary(
    Array.from({ length: 20 }, (_, i) => ({ ...layout, id: 'layout-' + i, name: 'Long '.repeat(11) + i })),
  )
  await trigger.click()
  await page.setViewportSize({ width: 320, height: 360 })
  await menu.waitFor()
  await fits(header, menu)
  await page.keyboard.press('End')
  assert.ok(await focused(button('Manage layouts')))
  await publishLibrary([])
  await trigger.waitFor({ state: 'hidden' })
  assert.ok(await focused(button('Project tools')))
})

test('held Enter applies one layout and Undo returns focus to its starter while a draft stays open', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, name, save, trigger, menu, restore } = app
  const starter = button('Use Message flow')
  const undo = button('Undo Message flow')
  const initial = restore('All directions')
  const messages = page
    .locator('.team-map')
    .getByRole('button', { name: 'Messages', exact: true, includeHidden: true })
  async function hold(target, changed) {
    await target.focus()
    await page.keyboard.down('Enter')
    // The first press can remove a button and change the focus target.
    await changed()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
  }
  await save('All directions')
  for (const [width, height] of [
    [320, 568],
    [1280, 720],
  ]) {
    await page.setViewportSize({ width, height })
    await page.keyboard.press('ControlOrMeta+,')
    await button('Workspace').press('Enter')
    await name.fill('Draft layout name')
    await hold(starter, () => undo.waitFor())
    assert.equal(await messages.getAttribute('aria-pressed'), 'true')
    await hold(undo, () => undo.waitFor({ state: 'hidden' }))
    assert.ok(await focused(starter))
    assert.equal(await messages.getAttribute('aria-pressed'), 'false')
    assert.equal(await name.inputValue(), 'Draft layout name')

    // With no draft, applying the starter returns to the Map. A held
    // key must not open the sidebar or re-open the header dialog.
    await name.fill('')
    await hold(starter, () => starter.waitFor({ state: 'hidden' }))
    assert.equal(await messages.getAttribute('aria-pressed'), 'true')
    assert.ok(await page.getByTitle('Show sidebar').isVisible())
    await hold(trigger, () => menu.waitFor())
    assert.ok(await focused(initial))
    await hold(initial, () => menu.waitFor({ state: 'hidden' }))
    assert.equal(await messages.getAttribute('aria-pressed'), 'false')
    assert.ok(await focused(trigger))
    assert.equal(await menu.count(), 0)
  }
})

test('Quick search previews a starter without applying it or losing a draft', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, name, read } = app
  const choice = (layout) => button('Use ' + layout)
  const search = async (query) => {
    await page.keyboard.press('ControlOrMeta+k')
    const input = page.getByRole('combobox', { name: 'Search workspace' })
    await input.fill(query)
    return input
  }
  const result = page.getByRole('option', { selected: true })
  const preview = async (layout, query) => {
    const input = await search(query)
    await result.filter({ hasText: layout }).filter({ hasText: 'Preview starter layout' }).waitFor()
    await input.press('Enter')
    await choice(layout).and(page.locator(':focus')).waitFor()
    assert.ok(
      await choice(layout).evaluate((el) => {
        const b = el.getBoundingClientRect()
        return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
      }),
    )
  }
  await button('Open Ari conversation').click()
  const draft = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await draft.fill('Review the diff')
  const view = () => page.evaluate(() => localStorage.getItem('relay:view'))
  const before = await view()
  await preview('Message flow', 'message flow')
  assert.equal(await view(), before)
  assert.equal(await read(), null)
  await choice('Message flow').press('Enter')
  await draft.waitFor()
  assert.equal(await draft.inputValue(), 'Review the diff')
  assert.equal(await view(), 'map')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 568 })
  await preview('Team canvas', 'starter team')
  await name.fill('Only a draft')
  await preview('Activity watch', 'activity watch')
  assert.equal(await name.inputValue(), 'Only a draft')
  await preview('Code review', 'layout code')
  assert.equal(await name.inputValue(), 'Only a draft')
  const all = await search('starters')
  const results = page.getByRole('option').filter({ hasText: 'Preview starter layout' })
  await results.nth(5).waitFor()
  assert.equal(await results.count(), 6)
  await results.filter({ hasText: 'Blocker watch' }).waitFor()
  await results.filter({ hasText: 'Pending messages' }).waitFor()
  await all.press('Escape')
  assert.equal(await view(), 'map')
  assert.equal(await read(), null)
})

test('held Enter in Quick search cannot submit the draft that regains focus', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, name, read, save, header } = app
  const input = page.getByRole('combobox', { name: 'Search workspace' })
  const selected = page.getByRole('option', { selected: true })
  const press = (key) => page.keyboard.press('ControlOrMeta+' + key)
  const find = async (text = 'Message flow') => {
    await press('k')
    await input.fill(text)
    await selected.filter({ hasText: text === 'Message flow' ? 'Saved layout' : text }).waitFor()
  }
  const hold = async (target) => {
    await page.keyboard.down('Enter')
    await target.and(page.locator(':focus')).waitFor()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    assert.ok(await focused(target))
  }

  await save('Message flow')
  const original = await read()
  await header.getByRole('button', { name: 'List', exact: true }).click()
  await press(',')
  const label = page.getByLabel('Display name')
  await label.fill('Temporary project name')
  await find()
  await input.press('ArrowDown')
  await selected.filter({ hasText: 'Preview starter layout' }).waitFor()
  await hold(button('Use Message flow'))
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'list')

  await name.fill('Unpublished layout')
  await find()
  await hold(name)
  assert.equal(await page.evaluate(() => localStorage.getItem('relay:view')), 'map')
  assert.equal(await name.inputValue(), 'Unpublished layout')
  assert.deepEqual(await read(), original)
  await button('Project').click()
  assert.equal(await label.inputValue(), 'Temporary project name')
  await button('Close settings').click()

  await button('Open Ari conversation').click()
  const chat = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await chat.fill('Check the diff')
  await find()
  await hold(chat)
  assert.equal(await chat.inputValue(), 'Check the diff')
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 390, height: 844 })
  await press('Shift+k')
  const goal = page.locator('[name=title]')
  await goal.fill('Untouched goal')
  await find()
  await hold(goal)
  assert.equal(await goal.inputValue(), 'Untouched goal')
  await page.keyboard.press('Escape')

  await find('New message')
  await input.press('Enter')
  const form = page.getByRole('dialog')
  await form.getByRole('combobox', { name: 'To', exact: true }).selectOption('a')
  const message = form.getByRole('textbox', { name: 'Message', exact: true })
  await message.fill('Do not send')
  const send = button('Send message')
  await send.focus()
  await find()
  await hold(send)
  assert.equal(await message.inputValue(), 'Do not send')
  await press('k')
  await button('Close quick search').focus()
  await hold(send)
  assert.equal(await message.inputValue(), 'Do not send')
})
