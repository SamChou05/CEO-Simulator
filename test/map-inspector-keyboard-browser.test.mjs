import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'
import { mapBoard } from './helpers/map-board.mjs'

async function focused(locator) {
  await locator.and(locator.page().locator(':focus')).waitFor()
  assert.ok(
    await locator.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    }),
    'Keyboard focus is visible on ' + locator,
  )
}

test('Enter on an agent reaches its first connection and Escape returns to the exact card or badge', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout, first, second }) => {
    p.workers = [ari, scout, first, second]
    p.messages = [
      [ari, scout],
      [first, second],
    ].map(([from, to], i) => ({
      id: 'post-' + i,
      from: from.id,
      to: to.id,
      kind: 'message',
      text: 'Check the current patch ' + i,
      state: 'received',
      at: 100 + i,
    }))
  })
  if (!app) return
  const { page, p, publish, errors, actions } = app
  const map = page.locator('.team-map')
  const control = (name) => map.getByRole('button', { name, exact: true })
  const agent = control('Focus Ari')
  const badge = map.locator('.team-map-link[title*="Ari"]')
  const row = map.locator('.mi-row').filter({ hasText: 'Check the current patch 0' })
  const key = (name) => page.keyboard.press(name)
  await agent.waitFor()
  for (const [width, height] of [
    [1280, 720],
    [390, 844],
    [640, 360],
  ]) {
    await page.setViewportSize({ width, height })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    if (await control('Hide connections').isVisible()) await control('Hide connections').click()
    await control('Show connections').waitFor()
    assert.equal(
      await agent.getAttribute('aria-controls'),
      await control('Show connections').getAttribute('aria-controls'),
    )
    assert.match(await agent.getAttribute('aria-description'), /Escape returns/)
    // Holding Enter must not follow through to a receipt or open a chat.
    await agent.focus()
    await page.keyboard.down('Enter')
    await focused(row)
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await focused(row)
    assert.equal(await control('View conversation').count(), 0)
    assert.ok(await control('Clear selection').locator('kbd').isVisible())
    await key('Enter')
    await focused(control('View conversation'))
    await key('Tab')
    await focused(control('Split chats'))
    p.workers.reverse()
    await publish()
    await focused(control('Split chats'))
    await key('Escape')
    await focused(agent)
    assert.equal(await agent.getAttribute('aria-pressed'), 'false')

    await badge.press('Space')
    await focused(row)
    assert.equal(await badge.getAttribute('aria-pressed'), 'true')
    await key('Escape')
    await focused(badge)

    // Work has no links. Files groups the same namesakes by checkout, with a
    // connection in the inspector even though there are no canvas badges.
    for (const name of ['Work', 'Files']) {
      await control(name).press('Enter')
      const writer = control('Focus Morgan · 222222')
      await writer.press('Space')
      if (name === 'Files') {
        await focused(map.locator('.mi-row'))
        await key('Enter')
        await focused(control('View conversation'))
      } else await focused(control('Open thread'))
      await key('Escape')
      await focused(writer)
    }
    await control('All').press('Enter')
  }
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('pointer and touch keep the inspector at the top, and keyboard wiring still chooses agents', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, button, errors } = app
  await page.setViewportSize({ width: 390, height: 844 })
  const card = button('Focus Nova')
  for (const action of ['click', 'tap']) {
    await card[action]()
    assert.equal(await card.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('.mi-row:focus').count(), 0)
    assert.equal(await page.locator('.mi-scroll').evaluate((el) => el.scrollTop), 0)
    assert.ok(await button('Clear selection').locator('kbd').isHidden())
    await card[action]()
    assert.equal(await card.getAttribute('aria-pressed'), 'false')
  }
  await button('Rules').press('Enter')
  await card.press('Enter')
  await focused(button('Choose recipient'))
  await page.keyboard.press('Enter')
  const to = page.locator('.map-card-focus:focus')
  await focused(to)
  assert.match(await to.getAttribute('aria-label'), /^Choose recipient /)
  assert.equal(await to.getAttribute('aria-controls'), null)
  await page.keyboard.press('Escape')
  await focused(button('New rule'))
  await button('Move Nova').press('ArrowRight')
  await focused(button('Move Nova'))
  assert.ok(await button('Reset layout').isVisible())
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
