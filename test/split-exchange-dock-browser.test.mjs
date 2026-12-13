// Source-bundled Chromium with local receipts. No coordinator or provider.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const dockKey = 'relay:split-exchange-dock:v1'
const widthKey = 'relay:split-exchange-width:v1'
const focused = (item) => item.evaluate((el) => document.activeElement === el)
const size = async (item) => (await item.boundingBox()).width

async function setup(t, blocked = false) {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'receipt',
      at: 100,
      from: ari.id,
      to: scout.id,
      kind: 'message',
      state: 'acted',
      text: 'Check the release notes',
    })
  })
  if (!app) return
  const { page, button, errors, actions } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  if (blocked)
    await page.evaluate((key) => {
      localStorage.setItem(key, 'unknown')
      const set = Storage.prototype.setItem
      Storage.prototype.setItem = function (k, value) {
        if (k === key) throw new DOMException('Blocked')
        set.call(this, k, value)
      }
    }, dockKey)
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const dialog = page.getByRole('dialog', { name: 'Split chats' })
  const exchange = dialog.getByRole('complementary', { name: 'Agent exchange' })
  const chat = (name) => dialog.getByRole('region', { name: 'Chat with ' + name })
  const a = chat('Ari')
  const b = chat('Scout Park')
  const editor = (name) => dialog.getByRole('textbox', { name: 'Message ' + name, exact: true })
  const radio = (name) => dialog.getByRole('radio', { name })
  const left = radio('Dock Exchange on the left')
  const center = radio('Center Exchange')
  const right = radio('Dock Exchange on the right')
  const handle = (edge) => dialog.getByRole('separator', { name: 'Resize Exchange from ' + edge })
  const saved = (key) => page.evaluate((k) => localStorage.getItem(k), key)
  return { ...app, dialog, a, b, exchange, editor, left, center, right, handle, saved }
}

async function order(...items) {
  const boxes = await Promise.all(items.map((item) => item.boundingBox()))
  for (let i = 1; i < boxes.length; i++) {
    assert.ok(Math.abs(boxes[i - 1].x + boxes[i - 1].width - boxes[i].x) < 1)
    assert.equal(boxes[i].y, boxes[0].y)
  }
}

test('dock Exchange with the keyboard, keep both drafts and search, then restore position and width', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, dialog, button, a, b, exchange, editor, center, left, right, handle, saved } = app
  const ratio = dialog.getByRole('separator', { name: 'Resize chats' })
  await ratio.press('ArrowLeft')
  await editor('Ari').fill('Update the notes')
  await editor('Scout Park').fill('Check the migration')
  await button('Exchange').press('Enter')
  await handle('right').press('ArrowRight')
  await button('Find in conversation').click()
  const search = exchange.getByRole('searchbox')
  await search.fill('release')
  await exchange.locator('mark').waitFor()
  await center.press('ArrowLeft')
  assert.ok(await focused(left))
  assert.ok(await left.isChecked())
  await order(exchange, a, b)
  assert.equal(await size(exchange), 362)
  assert.equal(await dialog.getByRole('separator').count(), 1)
  await handle('right').press('Shift+ArrowRight')
  assert.equal(await size(exchange), 426)
  await button('Swap sides').click()
  await order(exchange, b, a)
  assert.equal(await exchange.locator('.pair-entry').getAttribute('data-side'), 'right')
  await right.click()
  await order(b, a, exchange)
  assert.equal(await search.inputValue(), 'release')
  await handle('left').press('ArrowRight')
  assert.equal(await size(exchange), 410)
  await button('Expand chat with Ari').click()
  assert.equal(await right.isVisible(), false)
  await button('Exchange').press('Enter')
  assert.ok(await focused(search))
  await order(b, a, exchange)
  await page.setViewportSize({ width: 1110, height: 400 })
  await page.waitForFunction(
    () => document.querySelector('.split-exchange')?.getBoundingClientRect().width === 334,
  )
  assert.equal(await size(a), 368)
  assert.equal(await size(b), 368)
  await handle('left').press('ArrowLeft')
  assert.equal(await saved(widthKey), '410')
  await page.setViewportSize({ width: 390, height: 700 })
  await right.waitFor({ state: 'detached' })
  assert.equal(await dialog.getByRole('separator').count(), 0)
  assert.ok(await focused(button('Exchange')))
  assert.equal(await search.inputValue(), 'release')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth === el.clientWidth))
  await page.setViewportSize({ width: 1320, height: 820 })
  await handle('left').waitFor()
  await order(b, a, exchange)
  assert.equal(await size(exchange), 410)
  await handle('left').press('Escape')
  assert.ok(await focused(button('Exchange')))
  assert.equal(await ratio.getAttribute('aria-valuenow'), '48')
  assert.equal(await editor('Ari').inputValue(), 'Update the notes')
  assert.equal(await editor('Scout Park').inputValue(), 'Check the migration')
  await button('Close split chats').click()
  await button('Split chats').click()
  await button('Exchange').click()
  await order(a, b, exchange)
  assert.equal(await saved(dockKey), 'right')
  assert.equal(await size(exchange), 410)
  await button('Reset Exchange layout').press('Enter')
  await order(a, exchange, b)
  assert.ok(await center.isChecked())
  assert.equal(await size(exchange), 346)
  assert.equal(await saved(dockKey), null)
  assert.equal(await saved(widthKey), null)
})

test('each dock tracks the pointer one to one, cancels previews and keeps a temporary dock if storage fails', async (t) => {
  const app = await setup(t, true)
  if (!app) return
  const { page, button, dialog, exchange, left, center, right, handle, saved } = app
  await button('Exchange').click()
  assert.ok(await center.isChecked())
  for (const [dock, edge, step] of [
    [left, 'right', 42],
    [right, 'left', -42],
  ]) {
    await dock.click()
    const grip = handle(edge)
    assert.equal(await grip.getAttribute('aria-controls'), await exchange.getAttribute('id'))
    const { x, y, width, height } = await grip.boundingBox()
    const start = x + width / 2
    for (const cancel of [true, false]) {
      await page.mouse.move(start, y + height / 2)
      await page.mouse.down()
      await page.mouse.move(start + step, y + height / 2)
      assert.equal(await size(exchange), 388)
      assert.equal(await saved(widthKey), null)
      if (cancel) await page.keyboard.press('Escape')
      await page.mouse.up()
      assert.equal(await size(exchange), cancel ? 346 : 388)
    }
    await grip.dblclick()
    assert.equal(await size(exchange), 346)
    await grip.press('Home')
    assert.equal(await size(exchange), 280)
    await grip.press('End')
    assert.equal(await size(exchange), 544)
    await grip.press('Enter')
    assert.equal(await saved(widthKey), null)
    await dock.press('Escape')
    assert.ok(await focused(button('Exchange')))
    await button('Exchange').click()
    assert.ok(await dock.isChecked())
    assert.equal(await dialog.getByRole('separator').count(), 1)
    assert.equal(await saved(dockKey), 'unknown')
  }
})
