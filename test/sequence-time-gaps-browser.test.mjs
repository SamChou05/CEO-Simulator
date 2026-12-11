import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Sequence measures adjacent visible sends across task filters, windowing and Follow', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { project, page, show, button, errors } = board
  const start = 1700000000000
  project.tasks = [
    { id: 'review', title: 'Review draft', worker: 'Nova', status: 'completed', at: start, deps: [] },
  ]
  project.messages = Array.from({ length: 80 }, (_, i) => ({
    id: 'send-' + i,
    from: 'Nova',
    to: 'Atlas',
    kind: 'message',
    state: 'received',
    at: start + Math.max(0, i - 1) * 1000,
    text: 'Update ' + i,
    ...(i === 0 || i === 61 ? { task: 'review' } : {}),
  }))
  project.messages.push({ ...project.messages[0], at: undefined, id: 'missing', text: 'Unknown time' })
  await show()
  await button('Messages').click()
  await button('Replay messages').click()
  await button('Sequence diagram').click()
  const diagram = page.getByRole('region', { name: 'Message sequence' })
  const rows = diagram.locator('.sequence-row')
  const gap = (row) => row.locator('.sequence-gap')
  assert.equal(await diagram.locator('li').first().getAttribute('aria-setsize'), '80')
  assert.equal(await gap(rows.first()).count(), 0)
  assert.equal(await gap(rows.nth(1)).innerText(), '+0s')
  assert.ok(await rows.nth(1).locator('time').innerText())
  const offset = await rows.nth(1).evaluate((row) => {
    const center = (element) => {
      const box = element.getBoundingClientRect()
      return box.x + box.width / 2
    }
    return center(row.querySelector('time')) - center(row.querySelector('.sequence-gap'))
  })
  assert.ok(Math.abs(offset) < 1, 'Timestamp and elapsed time share a center line')

  await diagram.evaluate((el) => (el.scrollTop = el.scrollHeight))
  await diagram.getByText('Update 79', { exact: true }).waitFor()
  // The selected first row stays mounted alongside the distant render window.
  assert.ok(Number(await rows.nth(1).locator('..').getAttribute('aria-posinset')) > 2)
  assert.equal(await gap(rows.nth(1)).innerText(), '+1s')

  await button('Follow latest message').click()
  const current = diagram.locator('[aria-current=step]')
  const next = { ...project.messages[79], id: 'latest', at: start + 78500, text: 'Newest update' }
  project.messages.push(next)
  await show()
  await current.getByText('Newest update').waitFor()
  assert.equal(await gap(current).innerText(), '+500ms')
  next.actedAt = next.at + 60000
  next.state = 'acted'
  await show()
  assert.match(await current.getAttribute('aria-label'), /500 milliseconds since previous visible send/)
  await page.setViewportSize({ width: 320, height: 640 })
  await page.waitForFunction(() => {
    const row = document.querySelector('.sequence-row[aria-current=step]')
    const rail = row.querySelector('.sequence-rail').getBoundingClientRect()
    const bounds = row.querySelector('.sequence-gap').getBoundingClientRect()
    const receipt = row.parentElement.querySelector('.sequence-receipt').getBoundingClientRect()
    return (
      rail.width === 52 &&
      bounds.width > 0 &&
      bounds.x >= rail.x &&
      bounds.right <= rail.right &&
      bounds.bottom <= receipt.top
    )
  })

  await button('Filter replay by task').click()
  await page.getByRole('dialog').getByText('Review draft').click()
  await diagram.getByText('Update 0', { exact: true }).waitFor()
  await diagram.getByText('Update 61', { exact: true }).waitFor()
  assert.equal(await rows.count(), 2)
  assert.equal(await gap(rows.first()).count(), 0)
  assert.equal(await gap(rows.last()).innerText(), '+1m')
  assert.match(await rows.last().getAttribute('title'), /1 minute since previous visible send/)
  assert.deepEqual(errors, [])
})
