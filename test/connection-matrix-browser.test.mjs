// Offline Chromium and a paused SQLite coordinator, no provider or real checkout.
import assert from 'node:assert/strict'
import test from 'node:test'
import { start } from './helpers/team-project.mjs'

const team = ['Luna', 'Rio', 'Scout', 'Mira', 'Fern', 'Kit']
async function ready(t, names = team) {
  const app = await start(t)
  if (!app) return
  const { page, p, relay, map, button, assignment } = app
  await assignment.waitFor()
  p.workers = names.map((name, skin) => ({
    id: 'user-' + skin,
    name,
    skin,
    role: ['Lead', 'Builder', 'Reviewer', 'Tester', 'Designer', 'Writer'][skin % 6],
    chat: [],
  }))
  p.completionRules = []
  p.messages = []
  const now = Date.now() - 6000
  for (const [i, j, volume, mode] of [
    [0, 1, 8, 'now'],
    [0, 2, 3, 'next'],
    [0, 3, 0, 'paused'],
    [0, 5, 0, 'next'],
    [1, 0, 2],
    [1, 2, 19, 'next'],
    [1, 3, 3, 'now'],
    [2, 0, 4, 'next'],
    [2, 1, 6],
    [2, 3, 8],
    [2, 5, 3, 'next'],
    [3, 1, 2, 'next'],
    [4, 1, 9, 'now'],
    [4, 5, 1],
    [5, 2, 13, 'next'],
  ]) {
    const from = p.workers[i].id,
      to = p.workers[j].id
    if (mode)
      p.completionRules.push({
        id: 'route' + i + j,
        from,
        to,
        fromAccount: 'default',
        toAccount: 'default',
        paused: mode === 'paused',
        note: 'Private note',
        includeResult: false,
        defer: mode !== 'now',
      })
    for (let n = 0; n < volume; n++) {
      const id = i + '-' + j + '-' + n
      p.messages.unshift({
        id,
        from,
        to,
        kind: 'message',
        at: now + n * 100,
        text: 'Receipt ' + id,
        state: 'received',
        receivedAt: now + n * 100 + 60,
      })
    }
  }
  const publish = () => page.evaluate((s) => window.publish(s), relay.snapshot())
  await publish()
  await button('Map').click()
  await button('Rules ' + p.completionRules.length, map).click()
  const trigger = button('Connection matrix', map)
  await trigger.press('Enter')
  const matrix = page.getByRole('dialog', { name: 'Connection matrix' })
  await matrix.waitFor()
  return { ...app, matrix, publish, trigger, cell: (label) => button(label, matrix) }
}

test('read both directions, open the latest receipt and review a new connection from the keyboard', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, button, click, dialog, errors, actions, matrix, cell, trigger } = app
  await cell('Luna → Rio · As soon as possible').and(page.locator(':focus')).waitFor()
  assert.equal(await matrix.locator('tbody button').count(), 30)
  assert.doesNotMatch(await matrix.innerText(), /Private note/)
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await cell('Rio → Scout · Next assignment').and(page.locator(':focus')).waitFor()
  await cell('Messages').click()
  await cell('Rio → Scout · 19 messages').waitFor()
  await cell('Swap sender and recipient').click()
  assert.match(await matrix.locator('footer').innerText(), /No rule · 6 messages/)
  await cell('Latest receipt').click()
  await dialog.getByText('Receipt 2-1-5', { exact: true }).first().waitFor()
  await click('Close')
  await trigger.click()
  await cell('Rules').click()
  await cell('Scout → Rio · No rule').click()
  await cell('Add rule').press('Enter')
  await dialog.getByText('New rule', { exact: true }).waitFor()
  assert.deepEqual(await dialog.locator('.rule-pair strong').allTextContents(), ['Scout', 'Rio'])
  assert.deepEqual(actions, [])
  await click('Save rule')
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(actions, ['completionRule'])
  assert.ok(p.completionRules.some((r) => r.from === 'user-2' && r.to === 'user-1' && r.defer))
  await trigger.click()
  await cell('Scout → Rio · Next assignment').waitFor()
  await cell('Edit rule').click()
  await dialog.getByText('Edit rule', { exact: true }).waitFor()
  await click('Close')
  await trigger.click()
  await page.keyboard.press('Escape')
  await trigger.and(page.locator(':focus')).waitFor()
  assert.deepEqual(errors, [])
})

test('a phone keeps both axes visible on a large team, with namesakes and a changing roster', async (t) => {
  const names = [...team, ...Array.from({ length: 32 }, (_, i) => 'Teammate ' + i), 'Dev', 'Dev']
  const app = await ready(t, names)
  if (!app) return
  const { page, p, matrix, cell, trigger, publish, actions, errors } = app
  await page.setViewportSize({ width: 320, height: 568 })
  assert.equal(await matrix.locator('tbody button').count(), 40 * 39)
  await cell('Messages').tap()
  await cell('Kit → Scout · 13 messages').tap()
  await cell('Rules').tap()
  await page.setViewportSize({ width: 1280, height: 720 })
  await cell('Luna → Rio · As soon as possible').focus()
  await page.keyboard.press('End')
  await cell('Luna → Dev · ser-39 · No rule').and(page.locator(':focus')).waitFor()
  const assertVisible = async () => {
    const check = await matrix.evaluate((dialog) => {
      const active = dialog.querySelector('[aria-selected=true] button')
      const row = dialog.querySelector('tbody th[data-highlight=true]')
      const col = dialog.querySelector('thead th[data-highlight=true]')
      const a = active.getBoundingClientRect(),
        s = dialog.querySelector('.matrix-scroller').getBoundingClientRect()
      return [
        a.left >= row.getBoundingClientRect().right - 1 && a.right <= s.right,
        a.top >= col.getBoundingClientRect().bottom - 1 && a.bottom <= s.bottom,
        [active, row, col, ...dialog.querySelectorAll('.matrix-actions button,.matrix-modes button')].every(
          (el) => {
            const { x, y, width, height } = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
          },
        ),
        dialog.scrollWidth === dialog.clientWidth,
      ]
    })
    assert.deepEqual(check, [true, true, true, true])
  }
  await page.setViewportSize({ width: 320, height: 568 })
  await page.waitForFunction(() => {
    const current = document.querySelector('.matrix-scroller [aria-selected=true] button')
    return current?.getBoundingClientRect().right <= window.innerWidth
  })
  await assertVisible()
  p.workers.reverse()
  await publish()
  await matrix.locator('tbody tr:last-child th').getByText('Luna').waitFor()
  await cell('Luna → Dev · ser-39 · No rule').and(page.locator(':focus')).waitFor()
  await assertVisible()
  await cell('Swap sender and recipient').tap()
  await assertVisible()
  p.workers[0].archived = true
  await publish()
  await matrix.getByText(/This pair changed/).waitFor()
  await cell('Rules').and(page.locator(':focus')).waitFor()
  assert.equal(await cell('Add rule').count(), 0)
  await cell('Kit → Scout · Next assignment').tap()
  await assertVisible()
  await cell('Close matrix').tap()
  await trigger.waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('the initial direction skips ambiguous agents and a two-person grid supports arrows', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, matrix, cell, trigger, publish, actions, errors } = app
  await cell('Close matrix').click()
  await matrix.waitFor({ state: 'hidden' })
  p.workers = [...p.workers.slice(0, 3), { ...p.workers[0], archived: true }]
  await publish()
  await app.map.getByText('Kit', { exact: true }).first().waitFor({ state: 'hidden' })
  await trigger.click()
  const focused = (label) => cell(label).and(page.locator(':focus')).waitFor()
  await focused('Rio → Scout · Next assignment')
  assert.equal(await matrix.locator('tbody button').count(), 2)
  for (const arrow of ['ArrowLeft', 'ArrowDown']) {
    await page.keyboard.press(arrow)
    await focused('Scout → Rio · No rule')
    await page.keyboard.press(arrow === 'ArrowLeft' ? 'ArrowRight' : 'ArrowUp')
    await focused('Rio → Scout · Next assignment')
  }
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('held keys cannot open a replacement receipt or rule. Ambiguous receipts and routes stay unavailable', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, cell, publish, errors, matrix, actions } = app
  const next = {
    ...p.messages.find((m) => m.from === 'user-0' && m.to === 'user-1'),
    id: 'arrived',
    at: Date.now(),
  }
  await cell('Latest receipt').focus()
  await page.keyboard.down('Space')
  p.messages.unshift(next)
  await publish()
  await matrix.getByText(/9 messages/).waitFor()
  await page.keyboard.up('Space')
  await cell('Edit rule').focus()
  await page.keyboard.down('Space')
  p.completionRules[0].id = 'edited'
  p.completionRules[0].paused = true
  await publish()
  await cell('Luna → Rio · Paused').waitFor()
  await page.keyboard.up('Space')
  p.messages.push({ ...next })
  p.completionRules.push({ ...p.completionRules[0], id: 'duplicate' })
  await publish()
  await cell('Luna → Rio · Unavailable').waitFor()
  assert.equal(await cell('Edit rule').isDisabled(), true)
  assert.match(await matrix.locator('footer').innerText(), /8 messages/)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Exchange opens the two chats in sender order, even before a first message', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, matrix, cell, trigger, actions, errors, button } = app
  const pair = page.getByRole('dialog', { name: 'Split chats' })
  const history = pair.getByRole('complementary', { name: 'Agent exchange' })
  await cell('Scout → Rio · No rule').click()
  await cell('Open exchange').press('Enter')
  await history.waitFor()
  assert.equal(await matrix.isVisible(), false)
  assert.equal(await history.locator('.pair-entry').count(), 25)
  assert.deepEqual(
    await pair.locator('[data-split-chat]').evaluateAll((els) => els.map((el) => el.dataset.splitChat)),
    ['user-2', 'user-1'],
  )
  await button('Close split chats').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await trigger.tap()
  await cell('Rio → Mira · As soon as possible').tap()
  await cell('Luna → Mira · Paused').tap()
  await cell('Open exchange').tap()
  await history.getByText(/No messages yet/).waitFor()
  await button('Compose from Mira to Luna').tap()
  await page.locator('.panel-message').waitFor()
  await page.keyboard.press('Escape')
  await history.waitFor()
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('Pending shares Map counts and opens the oldest outstanding receipt in just that direction', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, cell, trigger, matrix, button, publish, errors, actions, dialog } = app
  const at = Date.now()
  const ask = {
    id: 'needs-reply',
    at,
    from: 'user-1',
    to: 'user-2',
    kind: 'question',
    text: 'Which file should I check?',
    state: 'received',
    receivedAt: at + 1,
  }
  const deferred = {
    id: 'later',
    at: at + 2,
    from: 'user-1',
    to: 'user-2',
    kind: 'message',
    text: 'Remember to update the tests.',
    state: 'sent',
    defer: true,
  }
  const back = {
    id: 'blocked',
    at: at + 3,
    from: 'user-2',
    to: 'user-1',
    kind: 'message',
    text: 'I found the file.',
    state: 'sent',
  }
  p.messages.unshift(
    back,
    deferred,
    ask,
    { ...ask, id: 'old', dismissed: true },
    { ...deferred, id: 'withdrawn', withdrawnAt: at + 10 },
  )
  await publish()
  await cell('Pending').click()
  await matrix.getByText('3 pending · 2 directions').waitFor()
  await cell('Next pending direction').press('Enter')
  await cell('Rio → Scout · 2 pending').waitFor()
  assert.match(await matrix.locator('footer').innerText(), /2 pending · Awaiting reply/)
  await cell('Previous pending direction').press('Enter')
  assert.match(await matrix.locator('footer').innerText(), /1 pending · Blocked/)
  await cell('Swap sender and recipient').click()
  await page.setViewportSize({ width: 320, height: 568 })
  await cell('Oldest pending').tap()
  await dialog.getByText(ask.text, { exact: true }).first().waitFor()
  await button('Close', dialog).click()
  await trigger.tap()
  await cell('Rio → Scout · 2 pending').tap()
  ask.state = 'acted'
  ask.actedAt = at + 20
  ask.result = 'Use config.ts'
  await publish()
  await matrix
    .locator('footer')
    .getByText(/1 pending · Deferred/)
    .waitFor()
  await cell('Oldest pending').tap()
  await dialog.getByText(deferred.text, { exact: true }).first().waitFor()
  await button('Close', dialog).click()
  await button('Messages', page.locator('.team-map')).click()
  const pending = page.getByLabel('Filter messages').locator('option[value=Pending]')
  assert.equal(await pending.innerText(), 'Pending · 2')
  await page.getByLabel('Filter messages').selectOption('Pending')
  await trigger.tap()
  assert.equal(await cell('Pending').getAttribute('aria-pressed'), 'true')
  await matrix.getByText('2 pending · 2 directions').waitFor()
  await cell('Close matrix').tap()
  assert.deepEqual(errors, [])
  assert.deepEqual(actions, [])
})

test('the Messages matrix follows the Map filter and opens only a matching receipt', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, map, matrix, button, cell, trigger, dialog, publish, actions, errors } = app
  await cell('Close matrix').click()
  const ask = p.messages.find((m) => m.id === '5-2-2')
  ask.kind = 'question'
  await publish()
  await button('Messages', map).click()
  await trigger.press('Enter')
  assert.equal(await cell('Messages').getAttribute('aria-pressed'), 'true')
  await cell('Kit → Scout · 13 messages').waitFor()
  await page.keyboard.press('Escape')
  const filter = page.getByLabel('Filter messages')
  await filter.selectOption('Questions')
  await trigger.press('Enter')
  await matrix.getByText(/Questions · Matching messages/).waitFor()
  const matched = cell('Kit → Scout · 1 message')
  await matched.and(page.locator(':focus')).waitFor()
  await cell('Rio → Scout · 0 messages').waitFor()
  await cell('Rules').click()
  await cell('Kit → Scout · Next assignment').waitFor()
  await cell('Messages').click()
  await matched.waitFor()
  await cell('Latest receipt').click()
  await dialog.getByText(ask.text, { exact: true }).first().waitFor()
  await button('Close', dialog).click()
  assert.equal(await filter.inputValue(), 'Questions')
  await trigger.click()
  ask.dismissed = true
  await publish()
  await cell('Kit → Scout · 0 messages').waitFor()
  assert.equal(await cell('Latest receipt').count(), 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})

test('equal-time receipts use Replay order for Latest, Oldest pending and filtered counts', async (t) => {
  const app = await ready(t)
  if (!app) return
  const { page, p, map, matrix, button, cell, trigger, dialog, publish, actions, errors } = app
  const question = {
    at: Date.now(),
    from: 'user-0',
    to: 'user-1',
    kind: 'question',
    state: 'received',
    receivedAt: Date.now() + 2,
  }
  p.messages = ['m', 'z', 'a'].map((id) => ({ ...question, id, text: 'Check file ' + id + '?' }))
  await publish()
  await matrix.getByText(/3 messages/).waitFor()
  async function checkReceipt(label, id) {
    await cell(label).click()
    await dialog
      .getByText('Check file ' + id + '?', { exact: true })
      .first()
      .waitFor()
    await button('Close', dialog).click()
  }
  await checkReceipt('Latest receipt', 'z')
  await trigger.click()
  await cell('Pending').click()
  await checkReceipt('Oldest pending', 'a')
  await button('Messages', map).click()
  await page.getByLabel('Filter messages').selectOption('Questions')
  await trigger.click()
  await cell('Luna → Rio · 3 messages').waitFor()
  await checkReceipt('Latest receipt', 'z')
  assert.deepEqual(actions, [])
  assert.deepEqual(errors, [])
})
