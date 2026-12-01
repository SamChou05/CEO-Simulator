// Offline production UI with simulated snapshot changes. The delivery test
// runs against a paused local coordinator with a real SQLite receipt.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store } from '../server/store.mjs'
import { chatProject } from './helpers/chat-project.mjs'

const excerpt = 'Check the 🦉 keyboard shortcuts.'
const text = '  Private context **only here**.\r\n\r\n' + excerpt + '\r\n\r\nNever forward this line.  '

async function setup(t) {
  const app = await chatProject(t, ({ ari, p }) => {
    p.paused = true
    ari.chat = [
      { id: 'prompt', role: 'user', text: 'Private prompt', at: 1 },
      { id: 'live', role: 'agent', text: 'Working', at: 2 },
      { id: 'plan', role: 'agent', text: 'Draft', at: 3, completedReply: true, planningReply: true },
      { id: 'final', role: 'agent', text, at: 4, completedReply: true },
    ]
  })
  if (!app) return
  const { page, button, errors } = app
  t.after(() => assert.deepEqual(errors, []))
  await button('Open Ari conversation').click()
  const share = button('Share reply with an agent')
  await share.waitFor()
  const picker = page.getByLabel('Original reply')
  const review = page.getByRole('dialog', { name: 'Share reply' })
  const preview = review.locator('pre')
  const to = review.getByRole('combobox', { name: 'To', exact: true })
  const send = button('Send message')
  async function select(selector, value) {
    await page
      .locator('.rd-chat:visible .rd-md ' + selector)
      .filter({ hasText: value })
      .evaluate((el, text) => {
        const node = el.firstChild
        const start = node.textContent.indexOf(text)
        getSelection().setBaseAndExtent(node, start, node, start + text.length)
      }, value)
    await share.click()
  }
  return { ...app, select, share, picker, review, preview, to, send }
}

test('phone sharing requires a deliberate excerpt or whole reply and never redirects a stale review', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, select, share, picker, review, preview, send, to, actions, ari, scout, publish } = app
  await page.setViewportSize({ width: 390, height: 844 })
  const editor = page.getByLabel('Message Ari', { exact: true })
  await editor.fill('Keep this draft')
  assert.equal(await share.count(), 1)
  await select('strong', 'only here')
  await picker.waitFor()
  assert.equal(await review.count(), 0)
  assert.equal(await button('Use whole reply').count(), 0)
  await button('Use selection').click()
  await page.getByText(/nonblank text/).waitFor()
  const raw = '  Private context **only here**.\r\n\r\n' + excerpt
  await picker.evaluate((el, n) => el.setSelectionRange(0, n), raw.replaceAll('\r\n', '\n').length)
  await button('Use selection').click()
  await review.waitFor()
  assert.equal(await preview.textContent(), raw.trim())
  assert.equal(await to.inputValue(), '')
  assert.ok(await send.isDisabled())
  assert.equal(await to.locator('option[value="text"], option[value="old"], option[value="a"]').count(), 0)
  await to.selectOption(scout.id)
  await review.getByText(/may start a turn/).waitFor()
  assert.ok(await send.isEnabled())
  assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth))
  scout.accountId = 'replaced'
  await publish()
  await review.getByText(/recipient changed/).waitFor()
  delete scout.accountId
  await publish()
  await to.locator('option[value="s"]').waitFor({ state: 'attached' })
  assert.equal(await to.inputValue(), '')
  assert.ok(await send.isDisabled())
  await to.selectOption(app.second.id)
  const defer = review.getByRole('checkbox', { name: /Deliver with next assignment/ })
  await defer.check()
  // Same selected substring, different private context outside it.
  ari.chat.at(-1).text += ' updated'
  await publish()
  await review.getByText(/can’t be verified/).waitFor()
  await review.locator('form').evaluate((el) => el.requestSubmit())
  assert.ok(await send.isDisabled())
  ari.chat.at(-1).text = text
  await publish()
  await preview.waitFor()
  assert.equal(await to.inputValue(), '')
  assert.ok(!(await defer.isChecked()))
  await button('Back').click()
  await share.waitFor()
  assert.equal(await editor.inputValue(), 'Keep this draft')
  await page.evaluate(() => getSelection().removeAllRanges())
  await share.press('Enter')
  await picker.waitFor()
  await button('Use whole reply').click()
  await preview.waitFor()
  assert.equal(await preview.textContent(), ari.chat.at(-1).text.trim())
  assert.equal(await to.inputValue(), '')
  await page.keyboard.press('Escape')
  await share.waitFor()
  assert.equal(await editor.inputValue(), 'Keep this draft')
  assert.deepEqual(actions, [])
  assert.doesNotMatch(
    await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])),
    /Private context|Never forward|🦉/,
  )
})

test('split review chooses a recipient explicitly and an unconfirmed send retries one developer receipt', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, button, select, review, preview, to, send, actions, p, ari, second } = app
  const db = new Store(':memory:')
  t.after(() => db.close())
  db.save(p)
  const relay = new Coordinator(db, new EventEmitter())
  const [project] = relay.projects
  await page.route('**/api/state', (r) => r.fulfill({ json: relay.snapshot() }))
  await page.route('**/api/action', async (route) => {
    const data = route.request().postDataJSON()
    actions.push(data)
    assert.equal(data.type, 'message')
    const result = await relay.action(data)
    return actions.length === 1 ? route.abort() : route.fulfill({ json: { result } })
  })
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  await page
    .getByRole('group', { name: 'Split chats with' })
    .getByRole('button')
    .filter({ hasText: 'Reviewer' })
    .click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  const left = pair.getByLabel('Message Ari', { exact: true })
  const right = pair.getByLabel('Message Scout Park', { exact: true })
  await left.fill('One draft')
  await right.fill('Other draft')
  for (let i = 0; i < 2; i++) {
    await select('p', excerpt)
    await preview.waitFor()
    assert.equal(await preview.textContent(), excerpt)
    assert.equal(await to.inputValue(), '')
    assert.ok(await send.isDisabled())
    await to.selectOption(second.id)
    await review.getByRole('checkbox', { name: /Deliver with next assignment/ }).check()
    await send.click()
    if (i === 0) {
      await page.getByText('Failed to fetch', { exact: true }).waitFor()
      await button('Cancel').click()
    } else {
      await page
        .getByRole('dialog', { name: 'Message details' })
        .getByText(/You sent this on behalf of/)
        .waitFor()
      await page.keyboard.press('Escape')
    }
    await pair.waitFor()
    assert.equal(await left.inputValue(), 'One draft')
    assert.equal(await right.inputValue(), 'Other draft')
  }
  assert.equal(actions.length, 2)
  assert.deepEqual(actions[0], actions[1])
  assert.doesNotMatch(JSON.stringify(actions), /Private|Never forward|One draft|Other draft/)
  assert.equal(project.messages.length, 1)
  const [m] = project.messages
  assert.deepEqual([m.text, m.from, m.to, m.createdByUser, m.defer], [excerpt, ari.id, second.id, true, true])
})
