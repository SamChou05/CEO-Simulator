import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('the Map distinguishes two-way traffic from standing rules and retains accessible badges', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, button, show, load, errors } = board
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
  const edge = page.locator('.team-map-link')
  const path = page.locator('.team-map-lines g path[marker-end]')
  const setting = async (badge) => {
    await button('Customize map').click()
    await button(badge).click()
    await button('Close customization').click()
  }
  await show()
  assert.equal(await path.getAttribute('marker-start'), null)
  assert.match(await path.getAttribute('marker-end'), /message\)/)
  await button('Rules 1').click()
  assert.match(await edge.innerText(), /Rule/)
  assert.match(await path.getAttribute('marker-end'), /ready\)/)
  const ruleDash = await path.getAttribute('stroke-dasharray')
  rule.paused = true
  await show()
  assert.equal(await edge.innerText(), 'Paused')
  assert.match(await edge.getAttribute('aria-label'), /Rule · Rio → Scout · Completion rule · Paused/)
  rule.fromAccount = 'former'
  await show()
  assert.equal(await edge.innerText(), 'Review')
  assert.match(await path.getAttribute('marker-end'), /review\)/)
  await button('Messages').click()
  assert.notEqual(await path.getAttribute('stroke-dasharray'), ruleDash)
  assert.equal(await path.getAttribute('marker-start'), null)
  p.messages.unshift({ ...p.messages[0], id: 'reply', at: 4, from: 'Rio', to: 'Scout', text: 'Thanks' })
  await show()
  assert.match(await path.getAttribute('marker-start'), /message\)/)
  await setting('Icons')
  assert.equal(await edge.innerText(), '')
  assert.equal(await edge.locator('svg').count(), 1)
  assert.match(await edge.getAttribute('aria-label'), /Scout → Rio/)
  await setting('Counts')
  assert.equal(await edge.innerText(), '2')
  assert.match(await edge.getAttribute('aria-label'), /2 links/)
  await load()
  assert.equal(await edge.innerText(), '2')
  await button('All').click()
  assert.equal(await edge.innerText(), '3')
  await edge.press('Enter')
  await page.locator('.mi-row').filter({ hasText: 'Review accounts' }).waitFor()
  await setting('Reset style')
  assert.match(await edge.innerText(), /Message/)
  assert.deepEqual(errors, [])
})
