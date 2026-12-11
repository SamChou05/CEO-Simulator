import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('focused Map keeps direct peers and safety warnings clear and gives way to wiring and dragging', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, errors } = app
  project.demo = false
  project.workers.find((w) => w.id === 'Bolt').accountId = 'missing'
  project.workers.find((w) => w.id === 'Pip').provider = 'claude'
  await show()
  const links = page.locator('.team-map-hit')
  const node = (id) => page.locator('.team-map-node[data-worker="' + id + '"]')
  const ids = (attr) =>
    page
      .locator('.team-map-node[data-' + attr + '=true]')
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.worker).sort())
  const warning = () =>
    node('Bolt').evaluate((el) => [
      getComputedStyle(el).opacity,
      ...['.map-card-state', '.map-card-account[data-warning=true]'].map((selector) => {
        const line = el.querySelector(selector)
        return [line.innerText, getComputedStyle(line).color, getComputedStyle(line).opacity]
      }),
    ])
  for (const theme of ['light', 'dark']) {
    await page.evaluate((theme) => (document.documentElement.dataset.theme = theme), theme)
    const original = await warning()
    assert.match(original[1][0], /Needs you/)
    assert.match(original[2][0], /Unavailable/)
    await button('Focus Nova').press('Enter')
    assert.equal(await links.count(), 2)
    assert.deepEqual(await ids('peer'), ['Atlas', 'Fern'])
    assert.deepEqual(await ids('dim'), ['Bolt', 'Pip'])
    assert.deepEqual(await warning(), original)
    assert.match(await node('Pip').innerText(), /Text only/)
    await button('Focus Bolt').press('Enter')
    assert.deepEqual(await ids('peer'), ['Atlas', 'Pip'])
    await page.keyboard.press('Escape')
  }
  await button('Focus Nova').click()
  await button('Connect from Atlas').press('Enter')
  assert.deepEqual(await ids('dim'), [])
  assert.deepEqual(await ids('peer'), [])
  await page.keyboard.press('Escape')
  assert.deepEqual(await ids('dim'), ['Bolt', 'Pip'])
  const grip = button('Move Bolt')
  const box = await grip.boundingBox()
  await page.mouse.move(box.x + 12, box.y + 12)
  await page.mouse.down()
  await page.mouse.move(box.x - 18, box.y + 28, { steps: 3 })
  assert.deepEqual(await ids('dim'), [])
  await page.keyboard.press('Escape')
  await page.mouse.up()
  assert.deepEqual(await ids('dim'), ['Bolt', 'Pip'])
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})

test('showing the full layer preserves selection, inspector, replay and mission boundaries', async (t) => {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project, show, button, load, errors } = app
  const links = page.locator('.team-map-hit')
  const direct = page.locator('.team-map-lines g[data-direct=true]')
  const setting = page.getByRole('switch', { name: 'Focus connections' })
  const inspector = page.locator('.team-map-inspector')
  await button('Focus Nova').click()
  await button('Customize map').click()
  assert.ok(await setting.isChecked())
  await setting.uncheck()
  await button('Done').click()
  assert.equal(await links.count(), 6)
  assert.equal(await direct.count(), 2)
  assert.equal(await page.locator('.team-map-node[data-dim=true]').count(), 0)
  await button('Work').click()
  assert.equal(await links.count(), 5)
  assert.equal(await direct.count(), 1)
  assert.equal(await inspector.locator('.mi-row').count(), 1)
  await button('Messages').click()
  assert.equal(await links.count(), 5)
  assert.equal(await direct.count(), 2)
  const edge = page.locator('.team-map-link[title*="Fern → Nova"]')
  await edge.press('Enter')
  assert.equal(await links.count(), 5)
  assert.equal(await direct.count(), 1)
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
  assert.equal(await inspector.locator('.mi-row').count(), 1)
  await button('Replay messages').click()
  assert.equal(await links.count(), 1)
  assert.equal(await direct.count(), 0)
  assert.ok(await edge.isVisible())
  await button('Close replay').click()
  assert.equal(await links.count(), 5)
  await load()
  assert.equal(await edge.getAttribute('aria-pressed'), 'true')
  assert.equal(await links.count(), 5)
  await button('Customize map').click()
  assert.equal(await setting.isChecked(), false)
  await button('Done').click()
  project.workers.push({ id: 'other', name: 'Outside', role: 'Reviewer', chat: [], skin: 2 })
  project.messages.push({
    id: 'outside',
    from: 'Nova',
    to: 'other',
    at: 12,
    text: 'Outside scope',
    kind: 'message',
    state: 'received',
  })
  await show(project, 'audit')
  await button('Work').click()
  await button('Focus Nova').click()
  assert.equal(await links.count(), 5)
  assert.equal(await direct.count(), 1)
  assert.equal(await button('Focus Outside').count(), 0)
  await button('Messages').click()
  assert.equal(await page.locator('.team-map-link[title*="Outside"]').count(), 0)
  await button('Work').click()
  await button('Customize map').click()
  await button('Reset style').click()
  assert.ok(await setting.isChecked())
  await button('Done').click()
  assert.equal(await links.count(), 1)
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
