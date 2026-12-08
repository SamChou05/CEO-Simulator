import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function fixture({ p, ari, scout, first, second }) {
  const message = (from, to, text, id, extra = {}) => ({
    id,
    from: from?.id,
    to: to.id,
    text,
    kind: 'message',
    at: 100,
    state: 'acted',
    ...extra,
  })
  p.completionRules = [
    {
      id: 'review',
      from: ari.id,
      to: first.id,
      fromAccount: 'default',
      toAccount: 'default',
      note: 'Review the code',
      defer: true,
    },
  ]
  p.messages = [
    message(ari, first, 'Which browser should we support?', 'question', {
      kind: 'question',
      result: 'Use current WebKit.',
    }),
    message(ari, second, 'Implement the sign-in button', 'feature'),
    message(undefined, ari, 'Personal assignment', 'user', { createdByUser: true }),
    ...Array.from({ length: 5000 }, (_, i) => message(scout, ari, 'Routine report ' + i, 'routine' + i)),
    message(first, ari, 'The replacement form is ready', 'form', {
      kind: 'handoff',
      files: 'src/ConfirmForm.tsx',
    }),
    message(first, second, 'Outside scope', 'outside'),
  ]
}

async function openThread(app) {
  const { page, button } = app
  await button('Open Ari conversation').press('Enter')
  const thread = page.locator('.panel-thread')
  const input = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await input.fill('Leave this thread draft alone')
  await thread.getByRole('button', { name: 'Messages', exact: true }).click()
  const peer = thread.getByRole('combobox', { name: 'Filter thread by teammate' })
  const rows = thread.locator('[data-thread-receipt]')
  const search = thread.getByRole('searchbox', { name: 'Find in messages' })
  const stars = thread.getByRole('button', { name: 'Starred messages' })
  return { thread, input, peer, rows, search, stars }
}

test('search the whole thread mailbox, star an exact result and address one of two namesakes', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { page, button, p, publish, first, second, actions, errors } = app
  const { thread, input, peer, rows, search, stars } = await openThread(app)
  assert.equal(await rows.count(), 40)
  await peer.press('Control+f')
  await search.fill('ConfirmForm')
  assert.equal(await rows.count(), 1)
  assert.match(await rows.innerText(), /Files · src\/ConfirmForm.tsx/)
  await search.press('Enter')
  assert.ok(await rows.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await button('Star message').click()
  await page.keyboard.press('Escape')
  await stars.click()
  assert.equal(await rows.count(), 1)
  await search.fill('WebKit')
  assert.equal(await rows.count(), 0)
  await stars.click()
  assert.match(await rows.innerText(), /Answer · Use current WebKit/)
  await search.fill('Outside scope')
  assert.equal(await rows.count(), 0)
  await search.press('Escape')
  await search.waitFor({ state: 'hidden' })
  await peer.selectOption({ label: 'Morgan · 111111' })
  assert.equal(await rows.count(), 2)
  assert.equal(await rows.getByRole('img', { name: 'Starred' }).count(), 1)
  await thread.getByRole('button', { name: 'Message', exact: true }).click()
  assert.equal(await page.getByRole('combobox', { name: 'To', exact: true }).inputValue(), first.id)
  await page.keyboard.press('Escape')
  await page.setViewportSize({ width: 320, height: 568 })
  const controls = thread.locator('.rd-mail-tools')
  assert.ok(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await thread.getByRole('button', { name: /Completion rule from Ari to Morgan · 111111/ }).click()
  await page.getByRole('heading', { name: 'Edit rule' }).waitFor()
  assert.equal(await page.getByRole('textbox', { name: /Note to recipient/ }).inputValue(), 'Review the code')
  await button('Cancel').click()
  await peer.selectOption({ label: 'Morgan · 222222' })
  assert.match(await rows.innerText(), /sign-in button/)
  await thread.getByRole('button', { name: /Completion rule from Ari to Morgan · 222222/ }).press('Enter')
  await page.getByRole('heading', { name: 'New rule' }).waitFor()
  await button('Cancel').click()
  p.workers.push({ ...second, archived: true })
  await publish()
  await thread.getByText(/This contact is unavailable/).waitFor()
  assert.equal(await rows.count(), 0)
  assert.equal(await thread.getByRole('button', { name: /Completion rule from/ }).count(), 0)
  assert.ok(await thread.getByRole('button', { name: 'New message' }).isDisabled())
  await peer.selectOption({ label: 'You' })
  assert.match(await rows.innerText(), /Personal assignment/)
  assert.equal(await input.inputValue(), 'Leave this thread draft alone')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('leaving thread message search restores the expanded page and reading position after new arrivals', async (t) => {
  const app = await chatProject(t, fixture)
  if (!app) return
  const { p, publish, errors } = app
  const { thread, rows, peer, search } = await openThread(app)
  const more = thread.getByRole('button', { name: /Show more messages/ })
  await more.press('Enter')
  await more.press('Enter')
  const anchor = rows.nth(67)
  await anchor.focus()
  await anchor.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  const before = await anchor.getAttribute('data-thread-receipt')
  const y = (await anchor.boundingBox()).y
  await anchor.press('Control+f')
  await search.fill('No matching content')
  assert.equal(await rows.count(), 0)
  p.messages.unshift({ ...p.messages[0], id: 'newest', text: 'New arrival' })
  await publish()
  await search.press('Escape')
  await search.waitFor({ state: 'hidden' })
  assert.equal(await rows.count(), 120)
  const original = thread.locator('[data-thread-receipt="' + before + '"]')
  assert.ok(Math.abs((await original.boundingBox()).y - y) <= 2)
  await peer.selectOption({ label: 'Morgan · 111111' })
  assert.equal(await rows.count(), 3)
  assert.deepEqual(errors, [])
})

test('split mailboxes keep separate searches and use the explicitly selected third teammate', async (t) => {
  const app = await chatProject(t, (args) => {
    fixture(args)
    args.p.messages.splice(4, 4999)
  })
  if (!app) return
  const { page, button, first, ari, scout, actions, errors } = app
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map
    .locator('.team-map-link')
    .filter({ has: page.locator('svg') })
    .and(map.getByRole('button', { name: /Scout Park → Ari/ }))
    .click()
  await button('Split chats').click()
  const left = page.getByRole('region', { name: 'Chat with Ari' })
  const right = page.getByRole('region', { name: 'Chat with Scout Park' })
  const search = (side) => side.getByRole('searchbox', { name: 'Find in messages' })
  const input = (side, agent) => side.getByRole('textbox', { name: 'Message ' + agent.name, exact: true })
  for (const [side, agent] of [
    [left, ari],
    [right, scout],
  ]) {
    await input(side, agent).fill('Draft for ' + agent.name)
    await side.getByRole('button', { name: 'Messages', exact: true }).press('Enter')
    await input(side, agent).press('Control+f')
    await search(side).fill(agent === ari ? 'ConfirmForm' : 'Routine report')
    assert.equal(await side.locator('[data-thread-receipt]').count(), 1)
  }
  await left
    .getByRole('combobox', { name: 'Filter thread by teammate' })
    .selectOption({ label: 'Morgan · 111111' })
  await left.getByRole('button', { name: 'Message', exact: true }).click()
  assert.equal(await page.getByRole('combobox', { name: 'To', exact: true }).inputValue(), first.id)
  await button('Cancel').click()
  await button('Swap sides').click()
  assert.equal(await search(left).inputValue(), 'ConfirmForm')
  assert.equal(await search(right).inputValue(), 'Routine report')
  await search(right).press('Escape')
  assert.equal(await search(right).count(), 0)
  assert.equal(await search(left).inputValue(), 'ConfirmForm')
  assert.equal(await input(left, ari).inputValue(), 'Draft for Ari')
  assert.equal(await input(right, scout).inputValue(), 'Draft for Scout Park')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
