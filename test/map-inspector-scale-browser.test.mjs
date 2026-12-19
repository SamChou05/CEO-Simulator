import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

// One unique snippet per pair, with alternating one- and two-line rows.
// The oldest message is at the bottom of the overview, far outside the
// initial scroll area even on a large display.
function team(project) {
  const workers = Array.from({ length: 40 }, (_, i) => ({
    id: 'w' + i,
    name: 'Peer ' + i,
    role: 'Reviewer',
    skin: i % 8,
    chat: [],
  }))
  const messages = []
  for (let i = 0; i < workers.length; i++) {
    for (let offset = 1; offset <= 8; offset++) {
      const n = messages.length
      messages.push({
        id: 'm' + n,
        at: n + 1,
        from: workers[i].id,
        to: workers[(i + offset) % workers.length].id,
        kind: 'message',
        state: 'received',
        text: 'Check-' + String(n).padStart(3, '0') + (n % 2 ? ' review the checkout on a small screen' : ''),
      })
    }
  }
  return { ...project, workers, messages, issues: [], events: [], tasks: [], missions: [] }
}

async function reachable(row) {
  await row.and(row.page().locator(':focus')).waitFor()
  await row.evaluate((button) => {
    const visible = () => {
      const r = button.getBoundingClientRect()
      return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    }
    if (!visible()) throw Error('Keyboard focus left the visible inspector')
  })
}

test('all 320 pairs remain searchable and keyboard reachable after clearing a selection', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, button, show, errors } = app
  const p = team(project)
  await show(p)
  const list = page.locator('.map-inspector .mi-list')
  const rows = list.getByRole('button')
  const count = page.locator('.mi-head .mi-count')
  const key = (name) => page.keyboard.press(name)
  const accessibility = await page.context().newCDPSession(page)
  for (const [width, height] of [
    [1280, 720],
    [320, 568],
  ]) {
    await page.setViewportSize({ width, height })
    const card = button('Focus Peer 0')
    await card.press('Enter')
    await reachable(rows.first())
    await key('Enter')
    await reachable(button('View conversation'))
    await key('Escape')
    await reachable(card)
    if (width === 320) await button('Show connections').click()
    await count.waitFor()
    assert.equal(await count.textContent(), '320')
    assert.equal(await rows.count(), 320)
    const visibility = (row) => row.evaluate((el) => getComputedStyle(el).contentVisibility)
    assert.equal(await visibility(rows.first()), 'visible')
    assert.equal(await visibility(rows.last()), 'auto')

    // DOM text and Playwright role counts alone can pass while Chromium
    // exposes unnamed buttons for skipped descendants to screen readers.
    const { nodes } = await accessibility.send('Accessibility.getFullAXTree')
    const names = nodes.filter((node) => node.role?.value === 'button').map((node) => node.name?.value)
    assert.equal(new Set(names.filter((name) => name?.includes('Check-'))).size, 320)
    assert.ok(names.includes('Peer 0 → Peer 1 Message · Received Check-000'))

    // Exercise the browser's own text search before touching a distant
    // button. Looking up the last row in Playwright alone could render it.
    const found = await page.evaluate(() => {
      const selection = getSelection()
      selection.removeAllRanges()
      if (!window.find('Check-001', false, false, true)) return
      const row = selection.anchorNode.parentElement.closest('.mi-row')
      const match = selection.toString()
      selection.removeAllRanges()
      row?.focus()
      return match
    })
    assert.equal(found, 'Check-001')
    await reachable(rows.nth(318))
    await key('Tab')
    await reachable(rows.last())
    assert.match(await rows.last().innerText(), /Check-000/)
    await key('Shift+Tab')
    await reachable(rows.nth(318))
    await key('Enter')
    await reachable(button('View conversation'))
    assert.equal(await count.textContent(), '1')
    assert.equal(await rows.count(), 1)
    assert.match(await rows.first().innerText(), /Check-001/)
    await key('Escape')
    if (width === 320) {
      await reachable(button('Show connections'))
      await button('Show connections').click()
    } else await reachable(page.locator('.mi-head h3'))
    await count.waitFor()
    assert.equal(await rows.count(), 320)
    await rows.last().click()
    assert.match(await rows.first().innerText(), /Check-000/)
    await button('Clear selection').click()
  }
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
