import { workspaceLink } from './helpers/workspace-nav.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:message-stars:v1'

function fixture({ p, ari, scout, first, second }) {
  p.workers = [ari, scout, first, second]
  p.tasks = [
    { id: 'qa', at: 1, title: 'Check the sign-in form', worker: ari.id, status: 'completed', deps: [] },
  ]
  p.missions = [{ id: 'run', goal: 'Check sign-in', at: 1, steps: [{ task: 'qa' }] }]
  p.messages = [
    {
      id: 'new',
      from: scout.id,
      to: ari.id,
      at: 48,
      kind: 'handoff',
      state: 'sent',
      defer: true,
      text: 'Ready for a second review',
    },
    {
      id: 'other',
      from: first.id,
      to: second.id,
      at: 34,
      kind: 'message',
      state: 'received',
      text: 'Investigating the redirect',
    },
    {
      id: 'a',
      from: scout.id,
      to: ari.id,
      at: 30,
      kind: 'message',
      state: 'received',
      replyTo: 'q',
      text: 'Use the new form',
    },
    {
      id: 'q',
      from: ari.id,
      to: scout.id,
      at: 20,
      kind: 'question',
      state: 'acted',
      task: 'qa',
      text: 'Which form do we use?',
      result: 'Use the new form',
    },
  ]
}

async function messages(app) {
  const { page, button } = app
  const map = page.locator('.team-map')
  const nav = page.getByLabel('Workspace navigation')
  const dialog = page.getByRole('dialog')
  const star = dialog.getByRole('button', { name: 'Star message' })
  const rows = page.locator('.records .record')
  await (await workspaceLink(page, 'Messages')).click()
  async function toggle(text, on = true) {
    await rows.filter({ hasText: text }).press('Enter')
    assert.equal(await star.getAttribute('aria-pressed'), String(!on))
    await star.press('Enter')
    assert.equal(await star.getAttribute('aria-pressed'), String(on))
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
  }
  const filter = map.getByRole('combobox', { name: 'Filter messages' })
  async function viewMap() {
    await rows.first().press('Enter')
    await button('Show on Map').press('Enter')
    await map.locator('.mi-row[aria-current="true"]').waitFor()
    await map.getByRole('button', { name: 'Clear selection' }).click()
    await filter.selectOption('Starred')
  }
  return { dialog, star, map, rows, filter, toggle, viewMap }
}

test('stars keep exact receipts in Messages, the scoped Map and Replay without saving the conversation', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, p, publish, button, actions, errors } = app
  const { rows, filter, map, toggle, viewMap } = await messages(app)
  await toggle('Which form')
  await toggle('second review')
  const saved = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k)), key)
  assert.deepEqual(await saved(), [
    [p.id, false, 'q', 'a', 's', 'question', 20],
    [p.id, false, 'new', 's', 'a', 'handoff', 48],
  ])
  await button('Starred').click()
  assert.equal(await rows.count(), 2)
  assert.equal(await rows.getByRole('img', { name: 'Starred' }).count(), 2)
  const search = page.locator('.list-controls input[type=search]')
  await search.fill('Which form')
  assert.equal(await rows.count(), 1)
  await search.fill('')
  await page.setViewportSize({ width: 320, height: 568 })
  const fits = await page.locator('.list-controls').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)
  assert.ok(fits)
  await page.setViewportSize({ width: 1320, height: 820 })
  await viewMap()
  const options = () => filter.locator('option').allTextContents()
  assert.ok((await options()).includes('Starred · 2'))
  await map.locator('.team-map-link').press('Enter')
  assert.equal(await map.locator('.mi-row').count(), 2)
  assert.equal(await map.locator('.team-map-lines [marker-start]').count(), 1)
  await button('Replay messages').click()
  const replay = map.getByRole('group', { name: 'Message replay' })
  assert.equal(await replay.getByRole('slider').getAttribute('aria-valuetext'), '1 of 2')
  assert.match(await replay.innerText(), /Which form/)
  await button('Next message').click()
  assert.match(await replay.innerText(), /second review/)
  await button('Close replay').click()
  const latest = p.messages[0]
  latest.state = 'received'
  latest.receivedAt = 100
  await publish()
  assert.ok((await options()).includes('Starred · 2'))
  await page.getByLabel('Mission filter').selectOption('run')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await filter.selectOption('Starred')
  assert.ok((await options()).includes('Starred · 1'))
  assert.match(await map.locator('.mi-row').innerText(), /Which form/)
  await map.locator('.team-map-link').press('Enter')
  await map.locator('.mi-row').click()
  await button('Star message').click()
  await page.keyboard.press('Escape')
  await map.getByText(/No starred messages here/).waitFor()
  assert.equal((await saved()).length, 1)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('stars reject ambiguous, changed and cross-project receipt identities and merge other tabs', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, p, publish, button, actions, errors } = app
  const { rows, star } = await messages(app)
  const other = [p.id, false, 'other', 'peer-111111', 'peer-222222', 'message', 34]
  const swap = (entries, emit = true) =>
    page.evaluate(
      ([key, entries, emit]) => {
        localStorage.setItem(key, JSON.stringify(entries))
        if (emit) window.dispatchEvent(new StorageEvent('storage', { key }))
      },
      [key, entries, emit],
    )
  await swap([
    null,
    { bad: true },
    ['x'],
    [p.id, true, ...other.slice(2)],
    ['another', false, ...other.slice(2)],
  ])
  await button('Starred').click()
  await page.getByText(/No starred messages here/).waitFor()
  await button('All').click()
  await rows.filter({ hasText: 'second review' }).click()
  await star.waitFor()
  // A star was saved elsewhere, but this tab has not received the event.
  await swap([other], false)
  await star.click()
  await page.keyboard.press('Escape')
  await button('Starred').click()
  assert.equal(await rows.count(), 2)
  await swap([other])
  await rows.filter({ hasText: 'second review' }).waitFor({ state: 'hidden' })
  assert.equal(await rows.count(), 1)
  const changed = p.messages.find((m) => m.id === 'other')
  const original = { ...changed }
  for (const patch of [{ at: 35 }, { from: original.to, to: original.from }, { kind: 'question' }]) {
    Object.assign(changed, original, patch)
    await publish()
    await page.getByText(/No starred messages here/).waitFor()
  }
  Object.assign(changed, original)
  await publish()
  await rows.waitFor()
  p.messages.push({ ...original })
  await publish()
  await page.getByText(/No starred messages here/).waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('blocked star storage still supports adding and removing a receipt within this tab', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, button, errors, actions } = app
  const { star, rows } = await messages(app)
  await page.evaluate((key) => {
    for (const prop of ['setItem', 'removeItem']) {
      const write = Storage.prototype[prop]
      Storage.prototype[prop] = function (k, ...args) {
        if (k === key) throw new Error('blocked')
        return write.call(this, k, ...args)
      }
    }
  }, key)
  await rows.first().click()
  await star.click()
  await page.getByText('Message stars are saved in this tab only.').waitFor()
  await page.keyboard.press('Escape')
  await button('Starred').click()
  assert.equal(await rows.count(), 1)
  await rows.click()
  await star.press('Enter')
  await page.keyboard.press('Escape')
  await page.getByText(/No starred messages here/).waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
