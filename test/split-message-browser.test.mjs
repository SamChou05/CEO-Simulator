// Offline production UI. The request-lifetime checks also use a paused,
// in-memory Relay coordinator so a dropped response can follow a real commit.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store } from '../server/store.mjs'
import { chatProject } from './helpers/chat-project.mjs'

async function split(t, role = 'Writer') {
  const app = await chatProject(t, ({ p, ari, second }) => {
    p.paused = true
    ari.chat.push({ id: 'a1', role: 'assistant', text: 'Build completed', at: 4 })
    second.chat.push({ id: 'm1', role: 'assistant', text: 'Checking the rollout', at: 6 })
  })
  if (!app) return
  const { page, button, ari, second, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  await button('Open Ari conversation').click()
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  const options = page.getByRole('group', { name: 'Split chats with' })
  await options.getByRole('button').filter({ hasText: role }).click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  await pair.waitFor()
  const pane = (w) => pair.locator('[data-split-chat="' + w.id + '"]')
  const left = pane(ari)
  const right = pane(second)
  const editor = left.getByRole('textbox', { name: 'Message Ari', exact: true })
  const combo = (name) => page.getByRole('combobox', { name, exact: true })
  const targets = async () => [await combo('From').inputValue(), await combo('To').inputValue()]
  const message = page.getByRole('textbox', { name: 'Message', exact: true })
  return { ...app, pair, left, right, editor, combo, targets, message }
}

test('each split chat keeps its own search and defaults unaddressed messages to its actual peer', async (t) => {
  const app = await split(t)
  if (!app) return
  const { page, button, publish, left, right, editor, targets, message, ari, scout, second, actions } = app
  const find = (area) => area.getByRole('textbox', { name: 'Find in chat' })
  const hits = () =>
    page.evaluate(() => Array.from(CSS.highlights.get('thread-find') ?? [], (r) => r.toString()).sort())
  for (const [pane, query] of [
    [left, 'Build'],
    [right, 'rollout'],
  ]) {
    await pane.getByRole('button', { name: 'Find in chat' }).click()
    await find(pane).fill(query)
  }
  assert.deepEqual(await hits(), ['Build', 'rollout'])
  await find(right).press('Escape')
  assert.deepEqual(await hits(), ['Build'])
  await find(left).press('Escape')
  assert.deepEqual(await hits(), [])

  await left.getByTitle('Send to a teammate').click()
  assert.deepEqual(await targets(), [ari.id, second.id])
  await button('Cancel').click()
  await button('Compose from Ari to Morgan · 222222').click()
  await message.fill('Addressed to the original profile.')
  ari.accountId = 'other'
  await publish()
  await page.getByRole('alert').filter({ hasText: 'This pair changed.' }).waitFor()
  assert.ok(await button('Send message').isDisabled())
  assert.equal(await message.inputValue(), 'Addressed to the original profile.')
  await button('Cancel').click()
  delete ari.accountId
  await publish()
  await button('Swap sides').click()
  await editor.fill('/message')
  await editor.press('Enter')
  assert.deepEqual(await targets(), [ari.id, second.id])
  await button('Cancel').click()
  await right.getByTitle('Send to a teammate').click()
  assert.deepEqual(await targets(), [second.id, ari.id])
  await button('Cancel').click()
  const command = '/tell Scout: Check the API.'
  await editor.fill(command)
  await editor.press('Enter')
  assert.deepEqual(await targets(), [ari.id, scout.id])
  await button('Rule').click()
  // Both covered forms preserve edits, but only the visible form can submit.
  await page.locator('.message-draft').evaluate((el) => el.closest('form').requestSubmit())
  await button('Message').click()
  await page.locator('form.completion-rule').evaluate((f) => f.requestSubmit())
  await button('Rule').click()
  second.accountId = 'replacement'
  await publish()
  await page.getByText('This rule or its agents changed.', { exact: false }).waitFor()
  assert.ok(await button('Save rule').isDisabled())
  await button('Message').click()
  assert.ok(await button('Send message').isDisabled())
  assert.ok(await button('Rule').isDisabled())
  assert.equal(await message.inputValue(), 'Check the API.')
  await button('Cancel').click()
  await button('Close split chats').click()
  assert.equal(await page.getByRole('textbox', { name: 'Message Ari' }).inputValue(), command)
  assert.deepEqual(actions, [])
})

test('a text-only split leaves the Codex message unaddressed and offers no pair sends', async (t) => {
  const app = await split(t, 'Text only')
  if (!app) return
  const { pair, left, targets, ari, combo, button, actions } = app
  assert.equal(await pair.locator('.split-compose').count(), 0)
  await left.getByTitle('Send to a teammate').click()
  assert.deepEqual(await targets(), [ari.id, ''])
  assert.equal(await combo('To').locator('option[value="text"]').count(), 0)
  assert.ok(await button('Send message').isDisabled())
  assert.deepEqual(actions, [])
})

test('reopening an unconfirmed slash command retries one receipt while revised and fresh drafts remain independent', async (t) => {
  const app = await split(t)
  if (!app) return
  const { p, ari, scout, second, page, pair, button, editor, combo, message, actions } = app
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  const relay = new Coordinator(db, new EventEmitter())
  const [project] = relay.projects
  const hold = Promise.withResolvers()
  t.after(() => hold.resolve())
  let lose = true
  let slow = false
  await page.route('**/api/state', (r) => r.fulfill({ json: relay.snapshot() }))
  await page.route('**/api/action', async (route) => {
    const data = route.request().postDataJSON()
    const delay = slow
    slow = false
    actions.push(data)
    const result = await relay.action(data)
    if (lose) {
      lose = false
      return route.abort()
    }
    if (delay) await hold.promise
    return route.fulfill({ json: { result } })
  })
  const command = '/tell Scout: Check the API.'
  const send = button('Send message')
  const delivered = async () => {
    await send.click()
    await page.getByRole('dialog', { name: 'Message details' }).waitFor()
    await page.keyboard.press('Escape')
    await pair.waitFor()
  }
  await editor.fill(command)
  await editor.press('Enter')
  await send.click()
  await page.getByText('Failed to fetch', { exact: true }).waitFor()
  await button('Cancel').click()
  assert.equal(await editor.inputValue(), command)
  await editor.press('Enter')
  await delivered()
  assert.deepEqual(actions[0], actions[1])
  assert.equal('commandKey' in actions[0], false)
  assert.equal(project.messages.length, 1)
  assert.equal(project.messages[0].id, actions[0].key)
  assert.equal(await editor.inputValue(), '')

  await editor.fill(command)
  await editor.press('Enter')
  await delivered()
  assert.notEqual(actions[2].key, actions[1].key)
  assert.equal(project.messages.length, 2)
  await editor.fill(command)
  await editor.press('Enter')
  await combo('From').selectOption(second.id)
  await delivered()
  assert.equal(await editor.inputValue(), command)
  assert.deepEqual([actions[3].from, actions[3].to], [second.id, scout.id])

  // Edit the same saved command after a lost reply. Its body and any
  // template text are part of the request, even with the same chat key.
  lose = true
  await editor.press('Enter')
  const lost = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/api/action'))
  await send.click()
  await lost
  await button('Templates').click()
  await button('Append').click()
  const revised = await message.inputValue()
  await delivered()
  assert.deepEqual([actions[4].from, actions[4].to], [ari.id, scout.id])
  assert.notEqual(actions[4].text, revised)
  assert.equal(actions[5].text, revised)
  assert.equal(new Set(actions.map((a) => a.key)).size, 5)
  assert.equal(project.messages.length, 5)

  // Cancel a pending send and retry before its response returns. The late
  // acknowledgement cannot clear a newly authored identical draft.
  slow = true
  await editor.fill(command)
  await editor.press('Enter')
  const pending = page.waitForRequest('**/api/action')
  await send.click()
  await pending
  assert.ok(await page.locator('.rd-body[inert] .message-draft').count())
  await button('Cancel').click()
  await editor.press('Enter')
  await delivered()
  assert.deepEqual(actions[6], actions[7])
  await editor.fill(command)
  const refreshed = page.waitForResponse('**/api/state')
  hold.resolve()
  await (await refreshed).finished()
  await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
  assert.equal(await editor.inputValue(), command)
  assert.equal(project.messages.length, 6)
})
