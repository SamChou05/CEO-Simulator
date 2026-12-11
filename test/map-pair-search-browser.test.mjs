import assert from 'node:assert/strict'
import test from 'node:test'
import { mapBoard } from './helpers/map-board.mjs'

test('Find in a Map conversation searches full scoped text and keeps the selected receipt as updates arrive', async (t) => {
  const board = await mapBoard(t)
  if (!board) return
  const { page, project: p, show, button, errors } = board
  p.workers = ['Rio', 'Echo'].map((name, skin) => ({ id: name, name, skin, role: 'Developer', chat: [] }))
  p.tasks = p.workers.map((w) => ({
    id: 'job' + w.id,
    worker: w.id,
    title: 'Check manifest',
    status: 'completed',
    at: 1,
    deps: [],
  }))
  p.issues = []
  p.events = []
  p.missions = [{ id: 'ship', goal: 'Release', at: 1, steps: p.tasks.map((t) => ({ task: t.id })) }]
  const note = (at, text, extra) => ({
    id: 'msg' + at,
    at,
    from: 'Rio',
    to: 'Echo',
    task: 'jobRio',
    text,
    state: 'acted',
    kind: 'message',
    ...extra,
  })
  const needle = 'Change [SKU.*] = $8'
  p.messages = [
    note(5051, needle, { task: undefined }),
    note(5050, 'No stock left'),
    note(5049, needle + ' again ' + needle, { from: 'Echo', to: 'Rio', task: 'jobEcho' }),
    ...Array.from({ length: 5000 }, (_, i) => note(5048 - i, 'Update ' + i)),
    note(48, 'Older shipment. '.repeat(63) + needle),
  ]
  const refresh = () => show(p, 'ship')
  const opened = () => page.evaluate(() => window.opened.splice(0))
  const region = page.getByRole('region', { name: 'Conversation history' })
  const box = page.getByRole('searchbox', { name: 'Find messages' })
  const matched = region.locator('[aria-current] mark')
  const count = page.getByRole('search', { name: 'Conversation search' }).getByRole('status')
  const visible = async () => {
    await matched.waitFor()
    assert.ok(
      await matched.evaluate((el) => {
        const view = el.closest('.pair-history').getBoundingClientRect()
        const text = el.getBoundingClientRect()
        return text.top >= view.top - 1 && text.bottom <= view.bottom + 1
      }),
    )
    assert.equal(await region.locator('.pair-entry').count(), 40)
  }
  await refresh()
  await page.locator('.team-map-link').press('Enter')
  await button('View conversation').click()
  await page.keyboard.press('Control+f')
  await box.fill(needle.toLowerCase())
  assert.equal(await count.innerText(), '2 / 2')
  assert.equal(await matched.innerText(), needle)
  await box.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg5049' }])
  await box.press('ArrowUp')
  assert.equal(await count.innerText(), '1 / 2')
  await visible()
  assert.equal(await matched.innerText(), needle)
  p.messages.unshift(...Array.from({ length: 130 }, (_, i) => note(6000 - i, needle)))
  await refresh()
  await visible()
  assert.equal(await count.innerText(), '1 / 132')
  assert.ok(await box.evaluate((el) => el === document.activeElement))
  await box.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg48' }])
  await button('Next match').click()
  await region.locator('[aria-current]').click()
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg5049' }])
  await page.setViewportSize({ width: 320, height: 568 })
  await button('Previous match').click()
  await visible()
  await box.press('ArrowUp')
  assert.equal(await count.innerText(), '132 / 132')
  await box.press('ArrowDown')
  assert.equal(await count.innerText(), '1 / 132')
  assert.ok(
    await page
      .locator('.pair-heading,.pair-find,.pair-history')
      .evaluateAll((nodes) =>
        nodes.every(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
        ),
      ),
  )
  await box.fill('No such receipt')
  assert.equal(await count.innerText(), 'No matches')
  assert.ok(await button('Previous match').isDisabled())
  await box.press('Enter')
  assert.deepEqual(await opened(), [])
  await box.press('Escape')
  assert.ok(await button('Find in conversation').evaluate((el) => document.activeElement === el))
  assert.ok(await region.isVisible())
  await button('Find in conversation').click()
  await box.fill('Older shipment')
  await button('Jump to latest').click()
  assert.equal(await box.count(), 0)
  await page.keyboard.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'message', id: 'msg6000' }])
  assert.deepEqual(errors, [])
})
