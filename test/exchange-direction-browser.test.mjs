import assert from 'node:assert/strict'
import test from 'node:test'
import { chatProject } from './helpers/chat-project.mjs'

function receipt(number, from) {
  return {
    id: 'message-' + number,
    at: 1782716400000 + number * 60000,
    kind: 'message',
    state: 'acted',
    from,
    to: from === 'a' ? 's' : 'a',
    text: 'Review ' + from + '-' + number,
  }
}

test('exchange directions scope paging, search and arrivals across a side swap', async (t) => {
  const app = await chatProject(t, ({ p }) => {
    p.messages = Array.from({ length: 90 }, (_, i) => receipt(90 - i, i % 2 ? 's' : 'a'))
  })
  if (!app) return
  const { page, p, button, publish, errors, actions } = app
  await button('Open Ari conversation').click()
  await page.getByTitle('Thread options').click()
  await page.getByText('Split chats', { exact: true }).click()
  await page
    .getByRole('group', { name: 'Split chats with' })
    .getByRole('button')
    .filter({ hasText: 'Reviewer' })
    .click()
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  const draft = (name) => pair.getByRole('textbox', { name: 'Message ' + name, exact: true })
  await draft('Ari').fill('Ari draft')
  await draft('Scout Park').fill('Scout draft')
  await button('Exchange').click()
  const exchange = pair.getByRole('complementary', { name: 'Agent exchange' })
  const direction = exchange.getByRole('combobox', { name: 'Conversation direction' })
  const rows = exchange.locator('.pair-entry')
  const count = exchange.getByRole('status')
  const current = rows.locator('mark')
  assert.equal(await direction.inputValue(), '')
  await direction.selectOption({ label: 'Ari → Scout Park' })
  assert.ok(
    await direction.evaluate((select) => {
      const style = getComputedStyle(select)
      const contentHeight =
        select.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
      return contentHeight >= parseFloat(style.fontSize) * 1.2
    }),
    'The selected direction should have room for a full line of text',
  )
  assert.equal(await rows.count(), 40)
  assert.equal(await rows.filter({ hasText: 'Review s-' }).count(), 0)
  await button('Earlier messages · 5').click()
  assert.equal(await rows.count(), 5)
  await button('Newer messages · 40').click()
  await button('Find in conversation').click()
  const search = exchange.getByRole('searchbox')
  await search.fill('Review')
  assert.equal(await count.innerText(), '45 / 45')
  await search.press('ArrowUp')
  await current.waitFor()
  assert.match(await rows.filter({ has: page.locator('mark') }).innerText(), /Review a-88/)
  p.messages.unshift(receipt(92, 's'), receipt(91, 'a'))
  await publish()
  await button('Jump to latest').filter({ hasText: '1' }).waitFor()
  assert.equal(await count.innerText(), '44 / 46')
  await button('Swap sides').click()
  assert.equal(await direction.inputValue(), 'a')
  assert.equal(await rows.filter({ hasText: 'Review a-88' }).getAttribute('data-side'), 'right')
  await search.press('Enter')
  await page.locator('.panel-message').getByText('Review a-88', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await direction.selectOption({ label: 'Scout Park → Ari' })
  assert.equal(await search.inputValue(), 'Review')
  assert.equal(await count.innerText(), '46 / 46')
  assert.equal(await rows.filter({ hasText: 'Review a-' }).count(), 0)
  await direction.selectOption({ label: 'Both directions' })
  assert.equal(await count.innerText(), '92 / 92')
  await button('Jump to latest').click()
  assert.equal(await rows.filter({ hasText: 'Review a-91' }).count(), 1)
  await direction.selectOption('s')
  p.messages = p.messages.filter((m) => m.from === 'a')
  await publish()
  await exchange.getByText('No receipts in this direction.').waitFor()
  assert.ok(await button('Jump to latest').isDisabled())
  await button('Close exchange').click()
  assert.equal(await draft('Ari').inputValue(), 'Ari draft')
  assert.equal(await draft('Scout Park').inputValue(), 'Scout draft')
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})
