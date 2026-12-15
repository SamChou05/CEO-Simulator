import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

test('find a filtered direction by qualified names without previewing or retargeting a draft', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, map, button, assignment, actions, errors } = app
  await assignment.waitFor()
  p.workers = Array.from({ length: 40 }, (_, i) => ({
    id: 'worker-' + String(i).padStart(6, '0'),
    name: i >= 38 ? 'Morgan' : 'Peer ' + i,
    role: 'Reviewer',
    skin: i % 6,
    chat: [],
  }))
  const [a, b] = p.workers
  const [first, second] = p.workers.slice(-2)
  p.messages = [
    {
      id: 'question',
      from: a.id,
      to: b.id,
      at: 100,
      receivedAt: 101,
      kind: 'question',
      text: 'Ready?',
      state: 'received',
    },
  ]
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await publish()
  await button('Map').click()
  await button('Messages', map).click()
  await page.getByLabel('Filter messages').selectOption('Questions')
  await button('Connection matrix', map).press('Enter')
  const matrix = page.getByRole('dialog', { name: 'Connection matrix' })
  const trigger = button('Find pair', matrix)
  const finder = page.getByRole('dialog', { name: 'Find pair' })
  const jump = button('Jump', finder)
  const sender = finder.getByLabel('Sender', { exact: true })
  const recipient = finder.getByLabel('Recipient', { exact: true })
  const selected = matrix.locator('[aria-selected=true] button')
  const original = 'Peer 0 → Peer 1 · 1 message'
  const destination = 'Morgan · 000039 → Morgan · 000038 · 0 messages'
  await trigger.press('Enter')
  await finder.getByLabel('Search sender').fill('moRG')
  assert.deepEqual(await sender.locator('option').allTextContents(), [
    'Choose sender',
    'Morgan · 000038',
    'Morgan · 000039',
  ])
  await finder.getByLabel('Search sender').fill('000039')
  await sender.press('m')
  await finder.getByLabel('Search recipient').fill('000038')
  await recipient.press('m')
  assert.equal(await jump.isEnabled(), true)
  assert.equal(await selected.getAttribute('aria-label'), original)
  await jump.press('Escape')
  await trigger.and(page.locator(':focus')).waitFor()
  assert.equal(await selected.getAttribute('aria-label'), original)
  await trigger.press('Enter')
  await finder.getByLabel('Search sender').fill('000039')
  await sender.press('m')
  await finder.getByLabel('Search recipient').fill('000038')
  await recipient.press('m')
  p.workers.reverse()
  await publish()
  await jump.press('Enter')
  await button(destination, matrix).and(page.locator(':focus')).waitFor()
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Pending', matrix).tap()
  await matrix.getByText('1 pending · 1 direction').waitFor()
  await trigger.tap()
  await sender.selectOption(first.id)
  await recipient.selectOption(second.id)
  second.archived = true
  await publish()
  await recipient.locator('option[value="' + second.id + '"]').waitFor({ state: 'detached' })
  assert.equal(await jump.isDisabled(), true)
  second.archived = false
  await publish()
  await recipient.locator('option[value="' + second.id + '"]').waitFor({ state: 'attached' })
  assert.equal(await recipient.inputValue(), '')
  await recipient.selectOption(b.id)
  p.workers.push({ ...first })
  await publish()
  await sender.locator('option[value="' + first.id + '"]').waitFor({ state: 'detached' })
  assert.equal(await jump.isDisabled(), true)
  await sender.selectOption(a.id)
  await jump.tap()
  await button('Peer 0 → Peer 1 · 1 pending', matrix).and(page.locator(':focus')).waitFor()
  await matrix.getByText('1 pending · 1 direction').waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Enter advances a unique sender and jumps to a unique recipient while ambiguous names need a choice', async (t) => {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, map, button, assignment, actions, errors } = app
  await assignment.waitFor()
  p.workers = ['Ari', 'Morgan', 'Morgan'].map((name, i) => ({
    id: 'worker-' + String(i).padStart(6, '0'),
    name,
    role: 'Reviewer',
    skin: i,
    chat: [],
  }))
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await publish()
  await button('Map').click()
  await button('Messages', map).click()
  await button('Connection matrix', map).click()
  const matrix = page.getByRole('dialog', { name: 'Connection matrix' })
  await button('Find pair', matrix).click()
  const finder = page.getByRole('dialog', { name: 'Find pair' })
  const from = finder.getByLabel('Search sender')
  const to = finder.getByLabel('Search recipient')
  const sender = finder.getByLabel('Sender', { exact: true })
  const recipient = finder.getByLabel('Recipient', { exact: true })
  await from.fill('morg')
  await from.press('Enter')
  assert.equal(await sender.inputValue(), '')
  await from.and(page.locator(':focus')).waitFor()
  await from.fill('ar')
  await from.press('Enter')
  await to.and(page.locator(':focus')).waitFor()
  assert.equal(await sender.inputValue(), p.workers[0].id)
  await to.fill('morg')
  await to.press('Enter')
  assert.equal(await recipient.inputValue(), '')
  await recipient.selectOption(p.workers[2].id)
  const jump = button('Jump', finder)
  assert.ok(await jump.isEnabled())
  p.workers[2].name = 'Scout'
  await publish()
  await recipient.locator('option[value="worker-000002"]').waitFor({ state: 'detached' })
  assert.ok(await jump.isDisabled())
  p.workers[2].name = 'Morgan'
  await publish()
  await recipient.locator('option[value="worker-000002"]').waitFor({ state: 'attached' })
  assert.equal(await recipient.inputValue(), '')
  await to.fill('000002')
  await to.press('Enter')
  await matrix
    .getByRole('button', { name: /^Ari → Morgan · 000002 ·/ })
    .and(page.locator(':focus'))
    .waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
