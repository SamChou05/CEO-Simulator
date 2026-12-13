// The real production UI runs offline with scripted project snapshots.
import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function note(at, text, extra = {}) {
  return {
    id: 'note-' + at,
    at: 1782716400000 + at * 60000,
    kind: 'message',
    state: 'acted',
    from: 'a',
    to: 's',
    text,
    ...extra,
  }
}
const reverse = { from: 's', to: 'a' }
async function setup(t, empty = false) {
  const app = await chatProject(t, ({ p, ari, scout }) => {
    ari.chat.push({
      id: 'a1',
      at: 1782716400000,
      role: 'assistant',
      text: 'The checkout form now validates each field before submission. I added coverage for expired cards and missing postal codes.',
    })
    scout.chat.push({
      id: 's1',
      at: 1782716460000,
      role: 'assistant',
      text: 'I’m checking how the form behaves with the keyboard open, including focus after a validation error.',
    })
    if (empty) return
    p.messages = [
      note(8, 'Which browser should I check next?', { ...reverse, kind: 'question', state: 'received' }),
      note(7, 'Duplicate receipt'),
      note(6, 'Conflicting receipt', { id: 'note-7', to: 'peer-111111' }),
      note(5, 'Wrong pair', { to: 'peer-111111' }),
      note(4, 'Withdrawn', { dismissed: true }),
      note(3, 'Updated the validation copy. Please check it at 320px.'),
      note(2, 'The postal code field loses focus on mobile.', reverse),
      note(1, 'Ready for review. Please check the checkout form.'),
    ]
    const accepted = p.messages.find((m) => m.id === 'note-2')
    ari.chat.push({
      id: accepted.id,
      role: 'peer',
      at: accepted.at,
      text: 'Submitted message with original sender metadata',
    })
    p.completionRules = [
      {
        id: 'review',
        from: ari.id,
        to: scout.id,
        fromAccount: 'default',
        toAccount: 'default',
        note: 'Review the result',
        includeResult: true,
        defer: true,
      },
    ]
  })
  if (!app) return
  const { p, page, button, ari, scout, errors, actions } = app
  t.after(() => {
    assert.deepEqual(errors, [])
    assert.deepEqual(actions, [])
  })
  await button('Open Ari conversation').click()
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  await page
    .getByRole('group', { name: 'Split chats with' })
    .getByRole('button')
    .filter({ hasText: 'Reviewer' })
    .click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  await pair.waitFor()
  const pane = (w) => pair.locator('[data-split-chat="' + w.id + '"]')
  const editor = (w) => pane(w).getByRole('textbox', { name: 'Message ' + w.name, exact: true })
  await editor(ari).fill('Add coverage for declined cards')
  await editor(scout).fill('Check the focus order on mobile')
  const exchange = pair.getByRole('complementary', { name: 'Agent exchange' })
  const rows = exchange.locator('.pair-entry')
  await button('Exchange').click()
  await exchange.waitFor()
  return { ...app, pair, exchange, rows, pane, editor }
}

test('exchange puts live, directed receipts between both drafts and opens the reviewed rule or message', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { page, p, button, publish, ari, scout, pair, exchange, rows, pane, editor } = app
  assert.equal(await rows.count(), 4)
  assert.equal(await rows.last().getAttribute('data-side'), 'right')
  assert.match(await rows.last().innerText(), /Reply pending/)
  const [a, middle, b] = await Promise.all([pane(ari), exchange, pane(scout)].map((r) => r.boundingBox()))
  assert.ok(a.x + a.width <= middle.x + 1 && middle.x + middle.width <= b.x + 1)
  await button('Find in conversation').click()
  const search = exchange.getByRole('searchbox')
  await search.fill('postal code')
  await exchange.locator('mark').waitFor()
  p.messages.unshift(note(9, 'Check Safari and Firefox.'))
  await publish()
  await button('Jump to latest').filter({ hasText: '1' }).waitFor()
  assert.equal(await search.inputValue(), 'postal code')
  await button('Swap sides').click()
  assert.equal(await rows.last().getAttribute('data-side'), 'left')
  await button('Jump to latest').click()
  const latest = rows.filter({ hasText: 'Check Safari and Firefox.' })
  await latest.click()
  await page.locator('.panel-message').getByText('Check Safari and Firefox.', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await exchange.waitFor()
  const edit = button('Edit rule from Ari to Scout Park')
  assert.match(await edit.innerText(), /Next assignment/)
  await edit.click()
  await button('Update rule').waitFor()
  await page.keyboard.press('Escape')
  await button('Add rule from Scout Park to Ari').click()
  await button('Save rule').waitFor()
  await page.keyboard.press('Escape')
  await button('Close exchange').press('Escape')
  await exchange.waitFor({ state: 'hidden' })
  assert.equal(await editor(ari).inputValue(), 'Add coverage for declined cards')
  assert.equal(await editor(scout).inputValue(), 'Check the focus order on mobile')
  assert.ok(await button('Exchange').evaluate((el) => el === document.activeElement))
  assert.ok(await pair.getByRole('separator', { name: 'Resize chats' }).isVisible())
})

test('the middle pane removes only repeated chat messages, and full chat search remains available', async (t) => {
  const app = await setup(t)
  if (!app) return
  const { exchange, pane, ari, scout } = app
  const repeat = exchange.getByRole('checkbox', { name: 'Also show these messages in chats' })
  const shared = pane(ari).getByText('The postal code field loses focus on mobile.', { exact: true })
  assert.equal(await shared.count(), 0)
  await pane(ari).getByText('Wrong pair', { exact: true }).waitFor()
  await repeat.check()
  await shared.waitFor()
  await pane(scout).getByText('Ready for review. Please check the checkout form.', { exact: true }).waitFor()
  await repeat.uncheck()
  await shared.waitFor({ state: 'hidden' })
  await pane(ari).getByRole('button', { name: 'Find in chat' }).click()
  const find = pane(ari).getByRole('textbox', { name: 'Find in chat' })
  await find.fill('postal code field')
  await shared.waitFor()
  await find.press('Escape')
  await shared.waitFor({ state: 'hidden' })
})

test('Exchange follows fresh messages through a resize and leaves both phone drafts intact', async (t) => {
  const app = await setup(t, true)
  if (!app) return
  const { page, pair, exchange, p, button, editor, ari, scout, publish, pane } = app
  await exchange.getByText(/No messages yet/).waitFor()
  await button('Add rule from Ari to Scout Park').click()
  await button('Save rule').waitFor()
  await page.keyboard.press('Escape')
  p.messages = Array.from({ length: 20 }, (_, i) => note(20 - i, 'Validation result ' + (20 - i)))
  await publish()
  await exchange.getByText('Validation result 20').waitFor()
  for (const [width, height] of [
    [984, 695],
    [320, 568],
    [666, 350],
  ]) {
    await page.setViewportSize({ width, height })
    await pane(ari).waitFor({ state: 'hidden' })
    await pane(scout).waitFor({ state: 'hidden' })
    await page.waitForFunction((width) => {
      const body = document.querySelector('.split-exchange .pair-history')
      return (
        innerWidth === width &&
        body &&
        body.clientHeight > 110 &&
        body.scrollHeight - body.scrollTop - body.clientHeight < 2
      )
    }, width)
    assert.ok(
      await pair.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight),
    )
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await pair.getByRole('group', { name: 'Choose chat' }).getByRole('button', { name: 'Scout Park' }).click()
  assert.equal(await editor(scout).inputValue(), 'Check the focus order on mobile')
  await button('Exchange').click()
  await button('Close exchange').click()
  await editor(scout).waitFor()
  await pair.getByRole('group', { name: 'Choose chat' }).getByRole('button', { name: 'Ari' }).click()
  assert.equal(await editor(ari).inputValue(), 'Add coverage for declined cards')
  await button('Exchange').click()
  scout.accountId = 'replacement'
  await publish()
  await pair.getByText('This pair changed.', { exact: false }).waitFor()
  assert.equal(await exchange.count(), 0)
})
