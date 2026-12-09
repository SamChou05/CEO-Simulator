// Real app bundle in offline Chromium. Pins are local navigation only.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { workspaceBundle } from './helpers/workspace-bundle.mjs'

async function fixture(t, configure) {
  const app = await chatProject(t, configure)
  if (!app) return
  const { page, button, actions, errors } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  const picker = page.getByRole('group', { name: 'Split chats with' }).getByRole('button')
  async function menu() {
    await page.getByTitle('Thread options').click()
    await page.getByText('Split chats', { exact: true }).click()
    await picker.first().waitFor()
  }
  async function choose(text) {
    await menu()
    await picker.filter({ hasText: text }).click()
    await pair.waitFor()
  }
  const sides = () =>
    pair.locator('[data-split-chat]').evaluateAll((nodes) => nodes.map((el) => el.dataset.splitChat))
  const query = page.getByRole('combobox', { name: 'Search workspace' })
  async function search(text = '') {
    await page.keyboard.press('ControlOrMeta+k')
    await query.fill(text)
  }
  const rows = page.getByRole('option').filter({ hasText: 'Pinned pair' })
  const stored = () =>
    page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('relay:split-pins:')))
  const pin = button('Pin split chats'),
    unpin = button('Unpin split chats')
  const close = () => button('Close split chats').click()
  await button('Open Ari conversation').click()
  return { ...app, pair, picker, menu, choose, sides, query, search, rows, stored, pin, unpin, close }
}

test('a pinned pair reopens from either thread and survives a reload with the chosen sides', async (t) => {
  const app = await fixture(t, ({ ari, second }) => {
    ari.chat.push({ role: 'agent', id: 'report', text: 'Private conversation', at: 4 })
    second.codex = 'opaque-cli-handle'
  })
  if (!app) return
  const {
    page,
    p,
    ari,
    second,
    button,
    pair,
    picker,
    menu,
    choose,
    sides,
    query,
    search,
    rows,
    stored,
    pin,
    unpin,
    close,
  } = app
  await page.getByRole('textbox', { name: 'Message Ari' }).fill('Private unsent instructions')
  await choose('Writer')
  await button('Swap sides').click()
  await pin.press('Enter')
  await unpin.waitFor()
  assert.deepEqual(await sides(), [second.id, ari.id])
  const saved = await stored()
  assert.equal(saved.length, 1)
  assert.deepEqual(JSON.parse(saved[0][1]), [
    [
      [second.id, 'codex', 'default'],
      [ari.id, 'codex', 'default'],
    ],
  ])
  assert.doesNotMatch(JSON.stringify(saved), /Private|opaque|fixture|Ari|Morgan/)
  await close()
  await page.setViewportSize({ width: 320, height: 640 })
  await menu()
  assert.equal(await picker.count(), 4)
  assert.equal(await picker.first().getAttribute('aria-description'), 'Pinned pair')
  assert.match(await picker.first().innerText(), /Morgan · 222222/)
  await picker.first().click()
  await unpin.waitFor()
  assert.deepEqual(await sides(), [ari.id, second.id])
  assert.ok(await pair.evaluate((e) => e.scrollWidth <= e.clientWidth + 1))
  await close()
  await button('Close').click()
  await button('Open Morgan · 222222 conversation').click()
  await menu()
  assert.equal(await picker.first().getAttribute('aria-description'), 'Pinned pair')
  assert.match(await picker.first().innerText(), /Ari/)
  await picker.first().click()
  await unpin.waitFor()

  // Recreate the whole entry point with the same browser storage.
  const output = await workspaceBundle({ production: true, fonts: true })
  await page.reload()
  await page.evaluate(
    (snapshot) => {
      window.EventSource = class {
        set onmessage(fn) {
          fn({ data: JSON.stringify(snapshot) })
        }
        close() {}
      }
    },
    { projects: [p], online: true, signedIn: true, models: [] },
  )
  await page.addStyleTag({ content: output('.css') })
  await page.addScriptTag({ content: output('.js') })
  await page.locator('header h1').waitFor()
  await search()
  assert.equal(await rows.count(), 0)
  await button('Agents').click()
  await rows.waitFor()
  await button('All').click()
  for (const term of ['Ari', 'Morgan', 'split Morgan Ari 222222']) {
    await query.fill(term)
    await rows.waitFor()
    assert.match(await rows.innerText(), /Morgan · 222222 ↔ Ari/)
  }
  assert.ok(await rows.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await query.press('Enter')
  await unpin.waitFor()
  assert.deepEqual(await sides(), [second.id, ari.id])
  await page.setViewportSize({ width: 1320, height: 820 })
  await button('Swap sides').click()
  assert.equal(
    await page.getByRole('textbox', { name: 'Message Ari' }).inputValue(),
    'Private unsent instructions',
  )
  await unpin.click()
  assert.deepEqual(await stored(), [])
  await search('split')
  await page.getByText(/No matches/).waitFor()
  assert.equal(await rows.count(), 0)
})

test('a held pair selection cannot jump to another namesake, account or project', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, p, first, second, choose, query, search, rows, pin, close } = app
  await choose('Writer')
  await pin.click()
  await close()
  await choose('Planner')
  await pin.click()
  await close()
  await search('split Morgan')
  await rows.nth(1).waitFor()
  assert.match(await rows.first().innerText(), /111111/)
  const main = { id: 'default', provider: 'codex', name: 'Personal', online: true, signedIn: true }
  const show = (project = p, accounts = [main]) =>
    page.evaluate((s) => window.publish(s), { projects: [project], online: true, signedIn: true, accounts })
  first.accountId = 'other'
  await show(p, [main, { ...main, id: 'other', name: 'Studio' }])
  await page.getByText(/This selection changed/).waitFor()
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /222222/)
  await query.press('Enter')
  assert.ok(await query.isVisible())
  await show(p, [{ ...main, accountChanged: true }])
  await rows.waitFor({ state: 'hidden' })
  await show()
  await rows.waitFor()
  second.archived = true
  await show()
  await rows.waitFor({ state: 'hidden' })
  second.archived = false
  await show()
  await rows.waitFor()
  await show({ ...p, workers: [...p.workers, { ...second, name: 'Replacement' }] })
  await rows.waitFor({ state: 'hidden' })
  await show()
  await rows.waitFor()
  await show({ ...p, id: 'other-project', cwd: '/other' })
  await rows.waitFor({ state: 'hidden' })
  await show()
  await rows.waitFor()
  await show({ ...p, demo: true })
  await rows.waitFor({ state: 'hidden' })
})

test('only six usable pairs count toward the pin limit, and an archive frees a slot', async (t) => {
  const app = await fixture(t, ({ p }) => {
    for (let i = 0; i < 7; i++)
      p.workers.push({ id: 'extra-' + i, name: 'Partner ' + i, role: 'Tester', skin: 1, chat: [] })
  })
  if (!app) return
  const { page, p, choose, pin, close, publish, stored } = app
  for (let i = 0; i < 6; i++) {
    await choose('Partner ' + i)
    await pin.click()
    await close()
  }
  await choose('Partner 6')
  assert.ok(await pin.isDisabled())
  await page.getByText(/Unpin one to add this pair/).waitFor()
  p.workers.find((w) => w.id === 'extra-0').archived = true
  await publish()
  await pin.click()
  const [[, raw]] = await stored()
  assert.equal(JSON.parse(raw).length, 6)
  assert.doesNotMatch(raw, /extra-0/)
  assert.match(raw, /extra-6/)
})

test('denied browser storage leaves pair navigation usable until the tab reloads', async (t) => {
  const app = await fixture(t)
  if (!app) return
  const { page, choose, pin, unpin, close, search, rows, stored } = app
  await page.evaluate(() => {
    for (const key of ['getItem', 'setItem', 'removeItem']) {
      const original = Storage.prototype[key]
      Storage.prototype[key] = function (name, ...args) {
        if (name.startsWith('relay:split-pins:')) throw new DOMException('Denied', 'SecurityError')
        return original.call(this, name, ...args)
      }
    }
  })
  await choose('Writer')
  await pin.click()
  await page.getByText('Pair pins last only until this tab reloads.').waitFor()
  await close()
  await search('split')
  await rows.click()
  await unpin.click()
  await pin.waitFor()
  assert.deepEqual(await stored(), [])
})
