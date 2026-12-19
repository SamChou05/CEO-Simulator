// Offline Chromium with host-shaped chat and run records. No checkout reads or provider calls.
import assert from 'node:assert/strict'
import test from 'node:test'
import { addChat, addReply } from '../server/conversation.mjs'
import { recordAttempt } from '../server/handoffs.mjs'
import { mapBoard } from './helpers/map-board.mjs'

async function inspect(t) {
  const app = await mapBoard(t)
  if (!app) return
  const { page, project: p, show, button } = app
  delete p.demo
  p.id = 'source'
  p.cwd = '/example/project'
  p.issues = []
  p.notes = []
  p.messages = []
  const w = p.workers[1]
  const task = p.tasks[1]
  w.cwd = '/example/feature'
  w.chat = []
  task.attempts = []
  w.run = {
    key: 'current',
    turn: 'turn',
    task: task.id,
    activity: [{ kind: 'file', count: 1, since: Date.now() }],
  }
  const attempt = recordAttempt(p, w, w.run, task)
  attempt.turn = w.run.turn
  addChat(w, 'agent', '~~~diff\n+old code\n~~~', 'prior')
  addChat(w, 'user', '~~~diff\n+user code\n~~~', w.run.key)
  addReply(w, 'item', 'Outside the block\n```diff\n@@ -1 +1 @@\n-return false\n+return ready', {
    delta: true,
  })
  p.events = [
    {
      id: 'event',
      kind: 'file',
      text: 'Editing files',
      detail: 'private path',
      worker: w.id,
      at: Date.now(),
    },
  ]
  await show()
  await button('Customize map').click()
  await button('Live').click()
  await button('Done').click()
  await button('Activity for Nova').press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Agent activity' })
  const changes = dialog.getByRole('button', { name: /View current changes/ })
  const code = dialog.locator('pre')
  return { ...app, w, attempt, dialog, changes, code }
}

test('Map follows a fenced agent message and opens current changes for the selected checkout only on request', async (t) => {
  const app = await inspect(t)
  if (!app) return
  const { page, project: p, show, w, dialog, changes, code, errors } = app
  assert.match(await dialog.innerText(), /Diff from agent chat/)
  assert.match(await dialog.innerText(), /Message started/)
  assert.match(await changes.innerText(), /Worktree · All contributors/)
  assert.equal(
    await dialog.locator('figure time').getAttribute('datetime'),
    new Date(w.chat.at(-1).at).toISOString(),
  )
  assert.equal(await code.locator('[data-tone=remove]').innerText(), '-return false')
  assert.equal(await code.locator('[data-tone=add]').innerText(), '+return ready')
  assert.doesNotMatch(
    await dialog.innerHTML(),
    /Outside the block|old code|user code|private path|example\/feature/,
  )

  addReply(w, 'item', ' && visible\n+<img src="x">\n```\nprivate prose', { delta: true })
  await show()
  assert.match(await code.innerText(), /ready && visible\n\+<img src="x">/)
  assert.equal(await code.locator('img').count(), 0)
  assert.doesNotMatch(await dialog.innerHTML(), /private prose/)
  addReply(w, 'item', '~~~patch filename\n+new code\n~~~~\nprivate prose', { phase: 'commentary' })
  await show()
  assert.equal(await code.innerText(), '+new code')
  addReply(
    w,
    'item',
    [
      '~~~ts',
      ...Array.from({ length: 12 }, (_, i) => 'const line' + i + ' = true'),
      'x'.repeat(800),
      '~~~',
    ].join('\n'),
    { phase: 'commentary' },
  )
  await page.setViewportSize({ width: 320, height: 568 })
  await show()
  assert.match(await dialog.innerText(), /Code from agent chat/)
  assert.match(await dialog.innerText(), /Last 8 lines/)
  assert.doesNotMatch(await code.innerText(), /line4 |return ready|x{241}/)
  assert.match(await code.innerText(), /line11 /)
  assert.equal(await code.locator('[data-tone=add]').count(), 0)
  assert.ok(
    await dialog.evaluate((d) => d.scrollWidth === d.clientWidth && d.scrollHeight === d.clientHeight),
  )
  assert.ok(await code.evaluate((el) => el.scrollWidth > el.clientWidth))
  await code.press('ArrowRight')
  await page.waitForFunction(() => document.querySelector('.desk-activity pre').scrollLeft > 0)
  const opened = () => page.evaluate(() => window.opened)
  assert.deepEqual(await opened(), [])
  await changes.press('Enter')
  assert.deepEqual(await opened(), [{ kind: 'git', worker: w.id }])
  assert.equal(await dialog.count(), 0)
  assert.deepEqual(errors, [])
})

test('Missing or conflicting turn evidence never falls back to old chat, event details or another agent', async (t) => {
  const app = await inspect(t)
  if (!app) return
  const { page, project: p, w, show, attempt, code, changes, dialog, errors } = app
  assert.equal(await code.count(), 1)
  const row = w.chat.at(-1)
  for (const [record, key, changed] of [
    [attempt, 'turn', 'other'],
    [attempt, 'accountId', 'other'],
    [attempt, 'endedAt', Date.now()],
    [attempt, 'cwd', p.cwd],
    [row, 'role', 'peer'],
    [row, 'planningReply', true],
    [row, 'at', attempt.startedAt - 1],
    [row, 'text', 'No code here'],
    [row, 'text', '~~~\nuntagged text\n~~~\nprivate prose'],
    [w, 'chat', [w.chat[0], row]],
    [w, 'chat', [...w.chat, row]],
    [p, 'notes', [{ worker: w.id, source: row.id }]],
  ]) {
    const before = record[key]
    record[key] = changed
    await show()
    assert.equal(await code.count(), 0, key)
    assert.equal(await changes.count(), 1, key)
    record[key] = before
  }
  for (const [record, key, value] of [
    [p, 'activityStale', true],
    [w.run, 'stop', 'requested'],
    [w.run, 'finishing', true],
    [w, 'provider', 'claude'],
  ]) {
    record[key] = value
    await show()
    assert.equal(await code.count(), 0, key)
    assert.equal(await changes.count(), 0, key)
    delete record[key]
  }
  await show()
  assert.equal(await code.count(), 1)
  delete w.run
  p.workers[0].run = { turn: 'other', task: p.tasks[0].id }
  await show()
  assert.equal(await code.count(), 0)
  assert.equal(await changes.count(), 0)
  await dialog.getByRole('combobox').selectOption('Atlas')
  assert.equal(await code.count(), 0)
  assert.match(await changes.innerText(), /Project checkout · All contributors/)
  await changes.click()
  assert.deepEqual(await page.evaluate(() => window.opened), [{ kind: 'git', worker: 'Atlas' }])
  assert.deepEqual(errors, [])
})
