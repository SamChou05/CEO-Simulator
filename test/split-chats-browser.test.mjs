// Full production UI. Captured requests use an offline snapshot and no model.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

test('open both sides of a Map connection, edit separately and review an exact-address message', async (t) => {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    p.messages.push({
      id: 'greeting',
      kind: 'message',
      text: 'Build attached',
      from: ari.id,
      to: scout.id,
      at: 5,
      state: 'received',
    })
    ari.chat.push({ id: 'first', role: 'assistant', text: 'Build completed', at: 4 })
    scout.chat.push({ id: 'second', role: 'assistant', text: 'Checking the build', at: 6 })
  })
  if (!app) return
  const { page, p, publish, ari, scout, button, actions, errors } = app
  const map = page.locator('.team-map')
  await map.getByRole('button', { name: 'Messages', exact: true }).click()
  await map.locator('.team-map-link').click()
  await button('Split chats').click()
  const dialog = page.getByRole('dialog', { name: 'Split chats' })
  const left = dialog.getByRole('region', { name: 'Chat with Ari' })
  const right = dialog.getByRole('region', { name: 'Chat with Scout Park' })
  const input = (chat, name) => chat.getByRole('textbox', { name: 'Message ' + name, exact: true })
  const a = input(left, ari.name)
  const b = input(right, scout.name)
  await a.fill('Ari’s work in progress')
  await b.fill('Scout’s separate draft')
  await b.press('ControlOrMeta+f')
  const search = right.getByRole('textbox', { name: 'Find in chat' })
  await search.fill('Checking')
  assert.equal(await left.getByRole('textbox', { name: 'Find in chat' }).count(), 0)
  await search.press('Escape')
  await button('Swap sides').click()
  assert.ok((await left.boundingBox()).x > (await right.boundingBox()).x)
  const divider = dialog.getByRole('separator', { name: 'Resize chats' })
  await divider.press('ArrowLeft')
  assert.equal(await divider.getAttribute('aria-valuenow'), '48')
  const box = await divider.boundingBox()
  await page.mouse.move(box.x + 3, box.y + 28)
  await page.mouse.down()
  await page.mouse.move(box.x + 130, box.y + 28, { steps: 6 })
  await page.mouse.up()
  const saved = Number(await divider.getAttribute('aria-valuenow'))
  assert.ok(saved > 55 && saved < 65)
  await button('Compose from Scout Park to Ari').click()
  const draft = page.getByRole('dialog', { name: 'New message' })
  const value = (name) => draft.getByRole('combobox', { name, exact: true }).inputValue()
  assert.equal(await value('From'), scout.id)
  assert.equal(await value('To'), ari.id)
  await button('Rule').click()
  await button('Cancel').click()
  await dialog.waitFor()
  assert.equal(await a.inputValue(), 'Ari’s work in progress')
  assert.equal(await b.inputValue(), 'Scout’s separate draft')
  assert.deepEqual(actions, [])
  await page.setViewportSize({ width: 320, height: 650 })
  const choose = dialog.getByRole('group', { name: 'Choose chat' })
  await choose.getByRole('button', { name: 'Ari' }).click()
  assert.equal(await a.inputValue(), 'Ari’s work in progress')
  assert.equal(await b.count(), 0)
  await choose.getByRole('button', { name: 'Scout Park' }).click()
  assert.equal(await b.inputValue(), 'Scout’s separate draft')
  assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await button('Compose from Ari to Scout Park').click()
  await draft.getByRole('textbox', { name: 'Message', exact: true }).fill('Verify the checkout.')
  await button('Send message').click()
  await page.getByRole('dialog', { name: 'Message details' }).waitFor()
  assert.deepEqual(
    actions.map(({ type, from, to, text, exactAddress }) => ({ type, from, to, text, exactAddress })),
    [{ type: 'message', from: ari.id, to: scout.id, text: 'Verify the checkout.', exactAddress: true }],
  )
  await page.keyboard.press('Escape')
  await dialog.waitFor()
  await page.setViewportSize({ width: 1320, height: 860 })
  await divider.waitFor()
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), saved)
  assert.equal(await a.inputValue(), 'Ari’s work in progress')
  assert.equal(await b.inputValue(), 'Scout’s separate draft')
  await button('Close split chats').click()
  await button('Split chats').click()
  await a.waitFor()
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), saved)
  await divider.press('Enter')
  assert.equal(await divider.getAttribute('aria-valuenow'), '50')
  scout.accountId = 'replacement'
  await publish()
  await dialog.getByText(/This pair changed/).waitFor()
  assert.equal(await dialog.getByRole('textbox').count(), 0)
  assert.equal(await dialog.locator('.split-compose').count(), 0)
  assert.equal(actions.length, 1)
  assert.deepEqual(errors, [])
})

test('start split chats from a thread with no prior messages, keep two same-name agents distinct', async (t) => {
  const app = await chatProject(t)
  if (!app) return
  const { page, p, ari, first, second, button, errors, actions } = app
  await button('Open Ari conversation').click()
  const original = page.getByRole('textbox', { name: 'Message Ari', exact: true })
  await original.fill('Draft before connecting')
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  const group = page.getByRole('group', { name: 'Split chats with' })
  const choices = group.getByRole('button')
  assert.equal(await choices.count(), 4)
  assert.equal(await group.getByText('Retired').count(), 0)
  await choices.filter({ hasText: 'Writer' }).click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  await pair.waitFor()
  const connected = pair.locator('[data-split-chat]')
  await connected.first().waitFor()
  assert.deepEqual(await connected.evaluateAll((nodes) => nodes.map((el) => el.dataset.splitChat)), [
    ari.id,
    second.id,
  ])
  assert.equal(await pair.locator('[data-split-chat="' + first.id + '"]').count(), 0)
  assert.equal(
    await pair.getByRole('textbox', { name: 'Message Ari', exact: true }).inputValue(),
    'Draft before connecting',
  )
  await pair.getByRole('button', { name: /Compose from Ari to Morgan/ }).click()
  const target = page.getByRole('combobox', { name: 'To', exact: true })
  assert.equal(await target.inputValue(), second.id)
  await button('Cancel').click()
  await button('Close split chats').click()
  assert.equal(await original.inputValue(), 'Draft before connecting')
  await button('Close').click()
  assert.deepEqual(actions, [])
  assert.deepEqual(p.messages, [])
  assert.deepEqual(errors, [])
})
