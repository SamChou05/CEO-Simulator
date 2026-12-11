import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('a withdrawn sequence receipt keeps keyboard navigation in the diagram on a phone', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project, show, button, errors } = board
  await page.setViewportSize({ width: 320, height: 640 })
  const message = (i, text) => ({
    id: 'receipt-' + i,
    at: i + 100,
    from: 'Nova',
    to: i % 2 ? 'Atlas' : 'Pip',
    kind: 'message',
    state: 'received',
    text,
  })
  project.messages = Array.from({ length: 300 }, (_, i) =>
    message(i, i === 151 ? 'Review the draft' : 'Update ' + i),
  )
  await show()
  await button('Messages').click()
  await button('Replay messages').click()
  await button('Sequence diagram').click()
  await button('Follow latest message').click()
  const diagram = page.getByRole('region', { name: 'Message sequence' })
  const current = diagram.locator('[aria-current=step]')
  project.messages.push(message(300, 'Latest update'))
  await show()
  assert.match(await current.innerText(), /Latest update/)
  await button('Follow latest message').press('ControlOrMeta+f')
  const search = page.getByRole('searchbox', { name: 'Find in timeline' })
  await search.fill('Review')
  project.messages.unshift(message(-1, 'Review the earlier draft'))
  await show()
  assert.match(await current.innerText(), /Review the draft/)
  await search.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened.splice(0)), [
    { kind: 'message', id: 'receipt-151' },
  ])
  await search.press('Escape')

  const receipt = diagram.getByRole('button', { name: 'Open receipt for step 153' })
  await receipt.focus()
  assert.ok(await receipt.evaluate((el) => el === document.activeElement))
  project.messages = project.messages.filter((m) => m.id !== 'receipt-151')
  await show()
  assert.equal(await current.count(), 0)
  assert.ok(await diagram.evaluate((el) => el === document.activeElement), 'focus stays in the diagram')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  await page.keyboard.press('End')
  assert.match(await current.innerText(), /Latest update/)
  assert.ok(await current.evaluate((el) => el === document.activeElement))
  await page.keyboard.press('ControlOrMeta+f')
  await search.fill('Review')
  assert.match(await current.innerText(), /Review the earlier draft/)
  project.messages.shift()
  await show()
  assert.equal(await current.count(), 0)
  assert.ok(await search.evaluate((el) => el === document.activeElement))
  await search.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.opened), [])
  assert.deepEqual(errors, [])
})
