import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('thread history, pending questions and Messages keep exact peer labels and receipt links', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('.shade').evaluate((node) => (node.className = 'shade drawer panel-thread'))
  const agent = (id, name) => ({ id, name, role: 'Developer', chat: [], skin: 1 })
  const me = agent('owner', 'Jay')
  const a = agent('agent-111111', 'Docs')
  const b = agent('agent-222222', 'DOCS')
  const other = agent('other', 'Morgan')
  const message = (id, from, to, text, at) => ({ id, kind: 'message', from, to, text, at, state: 'received' })
  const question = { ...message('ask', me.id, a.id, 'Which build?', 4), kind: 'question', state: 'sent' }
  const project = {
    id: 'p',
    name: 'Release',
    workers: [me, a, b, other],
    tasks: [],
    notes: [],
    events: [],
    issues: [],
    messages: [
      question,
      message('sent', me.id, b.id, 'See logs', 3),
      message('right', b.id, me.id, 'Same report', 2),
      message('left', a.id, me.id, 'Same report', 1),
      message('other', other.id, me.id, 'Unique name', 0),
    ],
  }
  me.chat.push({ id: 'left', role: 'peer', text: 'Same report', at: 1 })
  const show = () => page.evaluate((p) => window.show([p, { kind: 'thread', id: 'owner' }]), project)
  const tab = (name) => page.getByRole('button', { name, exact: true }).press('Enter')
  const row = (text) => page.locator('.rd-body button').filter({ hasText: text })
  const route = async (button, id) => {
    await button.press('Enter')
    assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [{ kind: 'message', id }])
  }
  const fits = async () =>
    assert.ok(
      await page
        .locator('.rd-body')
        .evaluate(
          (body) =>
            body.scrollWidth <= body.clientWidth &&
            Array.from(body.querySelectorAll('button')).every(
              (el) => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth + 1,
            ),
        ),
    )
  await show()
  const received = page.locator('.rd-chat-message').filter({ hasText: 'Same report' })
  assert.deepEqual(await received.locator('.rd-name').allTextContents(), [
    'Docs · 111111',
    'Jay',
    'DOCS · 222222',
    'Jay',
  ])
  assert.equal(await row('Unique name').locator('.rd-name').first().textContent(), 'Morgan')
  await route(row('Waiting on Docs · 111111'), 'ask')
  await route(row('Question to Docs · 111111'), 'ask')
  await route(row('Message to DOCS · 222222'), 'sent')
  await route(received.first(), 'left')
  await fits()

  project.workers.reverse()
  project.messages.reverse()
  await show()
  await route(received.filter({ hasText: 'DOCS · 222222' }), 'right')
  await tab('Messages')
  await route(row('Which build?').filter({ hasText: 'Docs · 111111' }), 'ask')
  await route(row('See logs').filter({ hasText: 'DOCS · 222222' }), 'sent')
  await route(row('Same report').filter({ hasText: 'Docs · 111111' }), 'left')
  await fits()

  await tab('Chat')
  // A snapshot can replace the pending question while Space is held.
  await row('Waiting on Docs · 111111').focus()
  await page.keyboard.down('Space')
  project.messages.unshift({ ...question, id: 'second', to: b.id, at: 5 })
  await show()
  await page.keyboard.up('Space')
  assert.deepEqual(await page.evaluate(() => window.events.splice(0)), [])
  await route(row('Waiting on DOCS · 222222'), 'second')
  project.messages.shift()

  a.name = b.name = 'Migration reviewer for the shared checkout'
  await show()
  await fits()
  assert.ok(await page.locator('.rd-outgoing [data-find-text]').first().isVisible())
  await route(row('Message to Migration reviewer for the shared checkout · 222222'), 'sent')

  project.workers = [me, a, agent(a.id, 'Conflicting profile'), other]
  project.messages.push({ ...message('human', undefined, me.id, 'User note', 5), createdByUser: true })
  await show()
  for (const view of ['Messages', 'Chat']) {
    await tab(view)
    const invalid = row(/Which build|See logs|Same report/)
    assert.equal(await invalid.count(), view === 'Chat' ? 5 : 4)
    for (const text of await invalid.allTextContents()) {
      assert.match(text, /Agent unavailable/)
      assert.doesNotMatch(text, /You|Migration reviewer|Conflicting profile/)
    }
    assert.match(await row('User note').innerText(), /You/)
    await route(row('See logs'), 'sent')
    await fits()
  }
  assert.deepEqual(errors, [])
})
