import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

function exchange() {
  const workers = ['a', 'b', 'c'].map((id) => ({
    id,
    name: 'Dev',
    role: 'Developer',
    skin: 1,
    chat: Array.from({ length: 180 }, (_, i) => ({
      id: 'r' + i,
      role: 'user',
      text: 'Later ' + i,
      at: i + 20,
    })),
  }))
  const question = {
    id: 'question',
    from: 'a',
    to: 'b',
    kind: 'question',
    text: 'Ship on Monday?',
    task: 't',
    at: 1,
    state: 'acted',
    receivedAt: 2,
    actedAt: 3,
    result: 'Tuesday.',
  }
  const reply = {
    id: 'answer',
    from: 'b',
    to: 'a',
    kind: 'message',
    text: 'Tuesday.',
    at: 3,
    state: 'received',
    receivedAt: 4,
    replyTo: question.id,
    resume: question.task,
  }
  const messages = [question, reply]
  for (const m of messages)
    workers
      .find((w) => w.id === m.to)
      .chat.unshift({ id: m.id, role: 'peer', at: m.receivedAt, text: 'Delivered: ' + m.text })
  return {
    id: 'p',
    name: 'Cart',
    cwd: '/fixture',
    workers,
    issues: [],
    events: [],
    notes: [],
    tasks: [{ id: 't', title: 'Set deadline', worker: 'c', status: 'completed', attempts: [] }],
    messages,
  }
}

test('question and answer receipts locate both sides of an old exchange after reassignment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = exchange()
  const show = (panel) => page.evaluate((args) => window.show(args), [p, panel])
  const events = () => page.evaluate(() => window.events.splice(0))
  for (const m of p.messages) {
    const receipt = { kind: 'message', id: m.id }
    for (const side of ['from', 'to']) {
      await show(receipt)
      await page
        .locator('.rd-identity')
        .nth(side === 'from' ? 0 : 1)
        .press('Enter')
      const [panel] = await events()
      assert.equal(panel.kind, 'thread')
      assert.equal(panel.id, m[side])
      assert.equal(panel.source, m.id)
      p.workers.reverse()
      await show(panel)
      const target = page.locator(
        side === 'from' ? '.rd-outgoing.rd-highlight' : '.rd-chat-message.rd-highlight',
      )
      assert.equal(await target.locator('[data-find-text]').innerText(), m.text)
      assert.ok(
        await target.evaluate((row) => {
          const view = row.closest('.rd-body').getBoundingClientRect()
          const rect = row.getBoundingClientRect()
          return rect.top >= view.top - 1 && rect.bottom <= view.bottom + 1
        }),
      )
      assert.ok(await target.evaluate((row) => row === document.activeElement))
      await page.keyboard.press('Enter')
      assert.deepEqual(await events(), [receipt])
    }
  }
  assert.deepEqual(errors, [])
})

test('receipt anchors fail closed on collisions and replacement snapshots, leaving ordinary thread navigation', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const p = exchange()
  const show = (project, panel) => page.evaluate((args) => window.show(args), [project, panel])
  const thread = async (project, index = 1) => {
    await show(project, { kind: 'message', id: 'question' })
    await page.locator('.rd-identity').nth(index).click()
    return page.evaluate(() => window.events.shift())
  }
  const valid = await thread(p)
  assert.equal(valid.source, 'question')
  for (const change of [
    (q, chat) => {
      q.state = 'sent'
      delete q.receivedAt
    },
    (q, chat) => chat.shift(),
    (q, chat) => chat.push({ ...chat[0] }),
    (q, chat) => (chat[0].role = 'user'),
    (q, chat) => chat[0].at++,
  ]) {
    const current = exchange()
    change(current.messages[0], current.workers[1].chat)
    const panel = await thread(current)
    assert.equal(panel.id, 'b')
    assert.equal(panel.source, undefined)
    await show(current, panel)
    await page.getByText('Later 179', { exact: true }).waitFor()
    await show(p, valid)
    await show(current, valid)
    assert.equal(await page.locator('.rd-highlight').count(), 0)
  }
  const outbound = await thread(p, 0)
  for (const change of [
    (p) => p.messages.push({ ...p.messages[0], to: 'c' }),
    (p) => p.messages.shift(),
    (p) => (p.messages[0].text = 'Replaced'),
    (p) => (p.messages[0].from = 'c'),
    (p) => p.workers.push({ ...p.workers[1] }),
    (p) => (p.id = 'other'),
  ]) {
    const current = exchange()
    change(current)
    for (const panel of [valid, outbound]) {
      await show(p, panel)
      assert.equal(await page.locator('.rd-highlight').count(), 1)
      await show(current, panel)
      assert.equal(await page.locator('.rd-highlight').count(), 0)
    }
  }
  p.workers[0].chat.push({ id: 'question', role: 'agent', text: 'Unrelated', at: 20 })
  assert.equal((await thread(p, 0)).source, undefined)
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
