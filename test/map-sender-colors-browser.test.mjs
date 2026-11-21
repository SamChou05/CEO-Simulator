import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('sender colors follow the actual direction, saved label and theme while keeping rule warnings distinct', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, button, project: p, load, show, errors } = board
  p.workers = ['Rio', 'Scout'].map((id, skin) => ({ id, name: id, skin, chat: [], role: 'Engineer' }))
  p.tasks = []
  p.issues = []
  p.events = []
  p.messages = [
    { id: 'm', from: 'Scout', to: 'Rio', at: 2, kind: 'message', state: 'received', text: 'Tests passed' },
  ]
  const rule = {
    id: 'r',
    from: 'Rio',
    to: 'Scout',
    fromAccount: 'default',
    toAccount: 'default',
    defer: true,
  }
  p.completionRules = [rule]
  const path = page.locator('.team-map-lines g path[marker-end]')
  const gradient = page.locator('.team-map-lines linearGradient')
  const stripe = (id) =>
    page
      .locator('[data-worker="' + id + '"] .map-card')
      .evaluate((el) => getComputedStyle(el, '::before').backgroundColor)
  const set = async (name) => {
    await button('Customize map').click()
    await button(name).click()
    await button('Close customization').click()
  }
  await show()
  assert.match(await path.getAttribute('marker-end'), /message\)/)
  await set('Sender')
  await set('Exchange')
  assert.match(await path.getAttribute('marker-end'), /Blue\)/)
  assert.equal(await path.getAttribute('marker-start'), null)
  assert.equal(await path.evaluate((el) => getComputedStyle(el).stroke), await stripe('Scout'))
  await button('Focus Rio').click()
  await button('Add map label').click()
  await page.getByRole('radio', { name: 'Teal' }).check()
  await button('Save label').click()
  p.messages.push({ ...p.messages[0], id: 'reply', at: 4, from: 'Rio', to: 'Scout', text: 'Thanks' })
  await load()
  await button('Messages').click()
  assert.match(await path.getAttribute('marker-end'), /Teal\)/)
  assert.match(await path.getAttribute('marker-start'), /Blue\)/)
  assert.equal(await path.getAttribute('stroke'), 'url(#' + (await gradient.getAttribute('id')) + ')')
  const peerHues = () =>
    page.locator('.map-card-exchange > span').evaluateAll((els) => els.map((el) => el.dataset.sender))
  assert.deepEqual(await peerHues(), ['Teal', 'Teal'])
  for (const theme of ['light', 'dark']) {
    await page.evaluate((value) => (document.documentElement.dataset.theme = value), theme)
    const [start, end] = await gradient
      .locator('stop')
      .evaluateAll((els) => els.map((el) => getComputedStyle(el).stopColor))
    assert.notEqual(start, end)
    assert.equal(start, await stripe('Scout'))
    assert.equal(end, await stripe('Rio'))
  }
  await button('Rules 1').click()
  assert.equal(await gradient.count(), 0)
  assert.match(await path.getAttribute('marker-end'), /Teal\)/)
  rule.paused = true
  await show()
  assert.match(await path.getAttribute('marker-end'), /paused\)/)
  rule.fromAccount = 'old'
  await show()
  assert.match(await path.getAttribute('marker-end'), /review\)/)
  await page.setViewportSize({ width: 320, height: 568 })
  await set('Accent')
  assert.match(await path.getAttribute('marker-end'), /review\)/)
  await button('Messages').click()
  assert.match(await path.getAttribute('marker-end'), /theme\)/)
  assert.deepEqual(await peerHues(), [undefined, undefined])
  assert.match(await path.getAttribute('marker-start'), /theme\)/)
  await set('Reset style')
  assert.match(await path.getAttribute('marker-end'), /message\)/)
  assert.equal(await page.locator('.map-card[data-stripe]').count(), 1)
  assert.deepEqual(errors, [])
})
