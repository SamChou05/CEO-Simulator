import test from 'node:test'
import assert from 'node:assert/strict'
import { detailsPage } from './helpers/details-page.mjs'

const worker = (id, name, role, extra) => ({ id, name, role, chat: [], skin: 2, ...extra })
const project = () => ({
  id: 'analytics',
  name: 'Analytics',
  tasks: [],
  messages: [],
  issues: [],
  events: [],
  notes: [],
  workers: [
    worker('w1', 'Ada', 'API'),
    worker('w2', 'Ben', 'Design', { queuePaused: true }),
    worker('w3', 'Sam', 'Tests'),
    worker('w4', 'Sam', 'Tests'),
    worker('w5', 'Chen', 'Docs'),
    worker('w6', 'Ari', 'Plans'),
    worker('w7', 'Gone', 'Legacy', { archived: true }),
  ],
})
const text = 'Check UTC offsets.\n**Keep** the sample dates.'
async function mount(t) {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const p = project()
  const show = (panel = {}) => page.evaluate((data) => window.show(data), [p, { kind: 'message', ...panel }])
  const button = (name) => page.getByRole('button', { name, exact: true })
  const box = (name) => page.getByRole('checkbox', { name })
  const update = page.getByRole('textbox', { name: 'Update', exact: true })
  const actions = []
  const host = { reply: 'first' }
  // The real panel awaits this acknowledgement. Navigation is captured
  // independently so a failed write cannot silently switch to a receipt.
  await page.exposeFunction('collect', (event) => {
    actions.push(event)
    if (event.type === 'sendUpdate') {
      if (host.reply instanceof Error) throw host.reply
      return host.reply
    }
  })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-message'
    window.events = { push: window.collect }
  })
  t.after(() => assert.deepEqual(errors, []))
  return { p, show, page, button, box, update, host, actions }
}

test('team update is user-only, separate from the original draft and explicit even after a failed attempt', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { p, show, page, button, box, update, host, actions } = ui
  await page.setViewportSize({ width: 320, height: 716 })
  const share = button('Share team update')
  p.demo = true
  await show()
  assert.equal(await share.count(), 0)
  p.demo = false
  await show({ worker: 'w1' })
  assert.equal(await share.count(), 0)
  await show()
  await button('Question').click()
  assert.equal(await share.count(), 0)
  await button('Handoff').click()
  assert.equal(await share.count(), 0)
  await button('Message').click()
  const direct = page.getByRole('textbox', { name: 'Message', exact: true })
  const files = page.getByRole('textbox', { name: 'Relevant files' })
  await direct.fill('Private instruction')
  await files.fill('private.ts')
  await box(/Deliver with next assignment/).check()
  await share.press('Enter')
  await page.keyboard.press('Tab')
  const search = page.getByRole('searchbox', { name: 'Find recipients' })
  assert.ok(await search.evaluate((el) => document.activeElement === el))
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)
  assert.equal(await box(/Gone/).count(), 0)
  assert.equal(await update.inputValue(), '')
  await search.fill('api')
  await page.keyboard.press('Tab')
  await page.keyboard.press('Space')
  assert.ok(await box(/Ada/).isChecked())
  await update.fill('  ' + text + '  ')
  const review = button('Review update')
  assert.ok(await review.isDisabled())
  await search.fill('w2')
  await box(/Ben.*Queue paused/).check()
  await search.clear()
  await button('Back to message').click()
  assert.equal(await direct.inputValue(), 'Private instruction')
  assert.equal(await files.inputValue(), 'private.ts')
  assert.ok(await box(/Deliver with next assignment/).isChecked())
  assert.ok(await share.evaluate((el) => document.activeElement === el))
  await share.click()
  await review.press('Enter')
  assert.deepEqual(actions, [])
  assert.equal(await page.locator('.rd-team .rd-copy').textContent(), text)
  assert.equal(await page.getByRole('listitem').count(), 2)
  assert.ok(await page.getByText('w2', { exact: true }).isVisible())
  const queue = button('Queue update')
  assert.ok(await queue.evaluate((el) => el.getBoundingClientRect().right <= innerWidth))
  host.reply = Error('Connection lost')
  await queue.press('Enter')
  await page.getByRole('alert').waitFor()
  assert.equal((await update.inputValue()).trim(), text)
  const [first] = actions
  assert.ok(first.data.key)
  assert.deepEqual(first, {
    type: 'sendUpdate',
    data: {
      key: first.data.key,
      text,
      recipients: [
        { id: 'w1', name: 'Ada', role: 'API' },
        { id: 'w2', name: 'Ben', role: 'Design' },
      ],
    },
  })
  const pending = Promise.withResolvers()
  host.reply = pending.promise
  await review.click()
  await queue.evaluate((el) => {
    el.click()
    el.click()
  })
  await button('Queueing…').waitFor()
  assert.deepEqual(actions, [first, first])
  pending.resolve('first')
  await button('Queue update').waitFor()
  assert.deepEqual(actions, [first, first, { kind: 'message', id: 'first' }])
})

test('changed or archived recipients revoke confirmation, with limits on agent count and encoded size', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { p, show, page, button, box, update, actions } = ui
  const share = button('Share team update')
  const original = p.workers
  p.workers = original.slice(0, 1)
  await show()
  assert.equal(await share.count(), 0)
  p.workers = original
  await show()
  await share.click()
  await box(/Ada/).check()
  await box(/Sam.*w3/).check()
  const review = button('Review update')
  await update.fill('🍊'.repeat(4097))
  assert.ok(await review.isDisabled())
  await update.fill(text)
  for (const change of [{ name: 'Adele' }, { role: 'QA' }, { archived: true }]) {
    await review.click()
    await button('Queue update').waitFor()
    Object.assign(p.workers[0], change)
    await show()
    assert.equal(await button('Queue update').count(), 0)
    assert.ok(await review.isDisabled())
    p.workers[0] = worker('w1', 'Ada', 'API')
    await show()
    assert.equal(await box(/Ada/).isChecked(), false)
    assert.equal(await update.inputValue(), text)
    await box(/Ada/).check()
  }
  p.workers = [...original, ...Array.from({ length: 50 }, (_, i) => worker('e' + i, 'Extra ' + i, 'QA'))]
  await show()
  await page.getByRole('group', { name: 'Recipients' }).evaluate((group) => {
    for (const box of [...group.querySelectorAll('input:not(:checked)')].slice(0, 48)) box.click()
  })
  await page.getByText(/50 selected/).waitFor()
  assert.ok(await box(/Extra 49/).isDisabled())
  await review.click()
  assert.equal(await page.getByRole('listitem').count(), 50)
  assert.deepEqual(actions, [])
})

test('each team receipt links to its own delivery and dismissal, with no jumps to conflicting IDs', async (t) => {
  const ui = await mount(t)
  if (!ui) return
  const { p, show, page, button, actions } = ui
  const m = {
    id: 'first',
    to: 'w1',
    updateId: 'u',
    kind: 'message',
    text,
    state: 'sent',
    defer: true,
    createdByUser: true,
    at: 10,
  }
  const other = { ...m, id: 'second', to: 'w2' }
  p.messages = [
    m,
    other,
    { ...m, id: 'third', to: 'w3', state: 'received' },
    { ...m, id: 'fourth', to: 'w4', state: 'acted' },
    { ...m, id: 'old', to: 'w5', updateId: 'another' },
  ]
  await show({ id: m.id })
  const group = page.getByRole('region', { name: 'Team update receipts' })
  const recipient = (name) => group.getByRole('button', { name })
  assert.equal(await recipient(/Chen/).count(), 0)
  assert.ok(await recipient(/Sam.*w3.*Received/).isVisible())
  assert.ok(await recipient(/Sam.*w4.*Acted on/).isVisible())
  await recipient(/Ben.*Next assignment/).press('Enter')
  await show({ id: other.id })
  await button('Dismiss delivery').click()
  await button('Confirm dismissal').click()
  assert.deepEqual(actions, [
    { kind: 'message', id: other.id },
    { type: 'dismissDeferred', data: { id: other.id } },
  ])
  other.dismissed = true
  await show({ id: m.id })
  assert.ok(await recipient(/Ben.*Dismissed/).isVisible())
  // Current assignments and matching display names cannot retarget a receipt.
  p.workers[1].name = 'Sam'
  p.workers.reverse()
  p.tasks = [{ id: 'future', title: 'Unrelated task', worker: 'w4', deps: [], status: 'working' }]
  await show({ id: m.id })
  assert.ok(await recipient(/Sam.*w2.*Dismissed/).isVisible())
  await recipient(/Sam.*w4.*Acted on/).click()
  assert.deepEqual(actions.at(-1), { kind: 'message', id: 'fourth' })
  await recipient(/Sam.*w2.*Dismissed/).click()
  assert.deepEqual(actions.at(-1), { kind: 'message', id: 'second' })
  p.workers = p.workers.filter((w) => w.id !== other.to)
  await show({ id: other.id })
  assert.equal(await button('Dismiss delivery').count(), 0)
  assert.ok(await group.getByText('Unavailable recipient').isVisible())
  p.messages.push({ ...other, updateId: 'different' })
  await show({ id: m.id })
  assert.equal(await group.count(), 0)
  assert.ok(await page.getByText(/Team receipts unavailable/).isVisible())
})
