// Offline Chromium with generated receipts. No worker or network actions.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

const key = 'relay:split-exchange-width:v1'
const desktop = { width: 1320, height: 820 }

async function setup(t) {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages = Array.from({ length: 36 }, (_, i) => ({
      id: 'receipt-' + i,
      at: Date.now() - i * 1000,
      kind: 'message',
      state: 'acted',
      from: i % 2 ? ari.id : scout.id,
      to: i % 2 ? scout.id : ari.id,
      text:
        'Assignment ' +
        i +
        ' — ' +
        (i % 5 ? 'Review the navigation and verify keyboard shortcuts. '.repeat(6) : 'A'.repeat(640)),
    }))
  })
  if (!app) return
  const { page, button, actions, errors } = app
  t.after(() => {
    assert.deepEqual(actions, [])
    assert.deepEqual(errors, [])
  })
  await button('Open Ari conversation').click()
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  await page
    .getByRole('group', { name: 'Split chats with' })
    .getByRole('button')
    .filter({ hasText: 'Reviewer' })
    .click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  const draft = (name) => pair.getByRole('textbox', { name: 'Message ' + name, exact: true })
  await draft('Ari').fill('My unsubmitted assignment')
  await draft('Scout Park').fill('My independent notes')
  const ratio = pair.getByRole('separator', { name: 'Resize chats' })
  await ratio.press('ArrowRight')
  const toggle = button('Exchange')
  const exchange = pair.getByRole('complementary', { name: 'Agent exchange' })
  const handle = (side) => pair.getByRole('separator', { name: 'Resize Exchange from ' + side })
  const left = handle('left'),
    right = handle('right')
  const saved = () => page.evaluate((k) => localStorage.getItem(k), key)
  const value = async (handle = right) => Number(await handle.getAttribute('aria-valuenow'))
  return { ...app, pair, draft, ratio, toggle, exchange, left, right, saved, value }
}

test('Exchange shares space equally, keeps the two-chat ratio and fits long messages at the wide cutoff', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, pair, toggle, exchange, ratio, left, right, value, saved, draft, button } = app
  const checkSize = async (width, chatWidth) => {
    await page.waitForFunction(
      (n) => document.querySelector('.split-exchange')?.getBoundingClientRect().width === n,
      width,
    )
    assert.equal(await value(left), width)
    assert.equal(await value(right), width)
    const sizes = await pair
      .locator('[data-split-chat]')
      .evaluateAll((els) => els.map((el) => el.getBoundingClientRect().width))
    assert.deepEqual(sizes, [chatWidth, chatWidth])
  }
  await toggle.click()
  await checkSize(346, 467)
  assert.equal(await left.getAttribute('aria-controls'), await exchange.getAttribute('id'))
  await left.press('ArrowLeft')
  assert.equal(await value(), 362)
  await right.press('Shift+ArrowRight')
  assert.equal(await value(left), 426)
  await right.press('End')
  await checkSize(544, 368)
  await page.setViewportSize({ width: 1110, height: 380 })
  await checkSize(334, 368)
  await right.press('ArrowRight')
  assert.equal(await saved(), '544')
  await page.setViewportSize({ width: 1109, height: 350 })
  await right.waitFor({ state: 'detached' })
  assert.equal(await pair.getByRole('separator').count(), 0)
  assert.ok((await exchange.boundingBox()).width > 1000)
  await page.setViewportSize(desktop)
  await checkSize(544, 368)
  await page.setViewportSize({ width: 1110, height: 380 })
  await checkSize(334, 368)
  await left.press('Enter')
  await checkSize(308, 381)
  assert.equal(await saved(), null)
  await left.press('Home')
  await checkSize(280, 395)
  await button('Find in conversation').click()
  await exchange.getByRole('searchbox').fill('Assignment 28')
  await exchange.getByText('Assignment 28', { exact: true }).waitFor()
  assert.ok(
    await exchange
      .locator('.pair-history')
      .evaluate(
        (el) =>
          el.clientHeight >= 80 && el.scrollHeight > el.clientHeight && el.scrollWidth === el.clientWidth,
      ),
  )
  assert.ok(await pair.evaluate((el) => el.scrollWidth === el.clientWidth))
  await right.press('Escape')
  await ratio.waitFor()
  assert.ok(await toggle.evaluate((el) => document.activeElement === el))
  assert.equal(await ratio.getAttribute('aria-valuenow'), '52')
  assert.equal(await draft('Ari').inputValue(), 'My unsubmitted assignment')
  assert.equal(await draft('Scout Park').inputValue(), 'My independent notes')
  await toggle.click()
  await checkSize(280, 395)
})

test('Exchange previews symmetrical mouse and touch drags, cancels safely and resets on double-click', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, toggle, right, left, saved, value } = app
  await toggle.click()
  const drag = async () => {
    const { x, y, width, height } = await right.boundingBox()
    await page.mouse.move(x + width / 2, y + height / 2)
    await page.mouse.down()
    await page.mouse.move(x + width / 2 + 40, y + height / 2)
    assert.equal(await value(left), 426)
    assert.equal(await saved(), null)
  }
  await drag()
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.equal(await value(), 346)
  await drag()
  await page.mouse.up()
  assert.equal(await saved(), '426')
  await left.dblclick()
  assert.equal(await saved(), null)
  assert.equal(await value(), 346)
  const session = await page.context().newCDPSession(page)
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 })
  const box = await left.boundingBox()
  const touch = (type, delta) =>
    session.send('Input.dispatchTouchEvent', {
      type,
      touchPoints:
        delta === undefined
          ? []
          : [{ x: Math.round(box.x + box.width / 2 + delta), y: Math.round(box.y + box.height / 2) }],
    })
  for (const end of ['touchCancel', 'touchEnd']) {
    await touch('touchStart', 0)
    await touch('touchMove', -40)
    await page.waitForFunction(
      () => document.querySelector('.split-exchange')?.getBoundingClientRect().width === 426,
    )
    assert.equal(await saved(), null)
    await touch(end)
    assert.equal(await saved(), end === 'touchEnd' ? '426' : null)
    assert.equal(await value(), end === 'touchEnd' ? 426 : 346)
  }
})

test('Unreadable sizing is ignored and denied writes allow temporary Exchange resizing', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, toggle, right, value, saved } = app
  await page.evaluate((k) => {
    localStorage.setItem(k, 'invalid')
    const set = Storage.prototype.setItem
    Storage.prototype.setItem = function (key, val) {
      if (key === k) throw new DOMException('Blocked')
      set.call(this, key, val)
    }
  }, key)
  await toggle.click()
  assert.equal(await value(), 346)
  await right.press('ArrowLeft')
  assert.equal(await value(), 330)
  await toggle.click()
  await toggle.click()
  assert.equal(await value(), 330)
  assert.equal(await saved(), 'invalid')
})
