import test from 'node:test'
import assert from 'node:assert/strict'
import { reviewHandoff } from '../server/handoff-evidence.mjs'
import { detailsPage } from './helpers/details-page.mjs'

const handoff = {
  id: 'queued-handoff',
  kind: 'handoff',
  to: 'b',
  from: 'c',
  defer: true,
  state: 'sent',
  at: 15,
  text: '  Ready <em>literal</em>\n  Test 🧪  ',
  files: 'src/' + 'nested-'.repeat(80) + 'index.ts',
  remaining: 'Run tests.\nVerify UI.',
}
const message = {
  id: 'queued-note',
  kind: 'message',
  to: 'b',
  from: 'a',
  defer: true,
  state: 'sent',
  text: 'Second entry',
  at: 10,
}

async function setup(t, edit) {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  t.after(() => assert.deepEqual(errors, []))
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const task = {
    id: 'docs',
    worker: 'a',
    assignmentVersion: 'v1',
    status: 'interrupted',
    title: 'Release docs',
    deps: [],
    at: 1,
    attempts: [{ id: 'prior', worker: 'a', cwd: '/docs', status: 'interrupted', startedAt: 2, endedAt: 3 }],
  }
  const worker = (id, name) => ({
    id,
    name,
    missionVersion: id,
    role: 'Editor',
    skin: 1,
    chat: [{ role: 'agent', text: 'PRIVATE chat', id: 'reply', at: 1 }],
  })
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    tasks: [task],
    events: [],
    issues: [],
    notes: [],
    workers: [
      worker('a', 'Ada'),
      worker('b', 'Ben'),
      { ...worker('c', 'Lee'), cwd: '/draft', branch: 'draft', accountId: 'studio' },
      worker('d', 'Lee'),
    ],
    messages: [
      { ...message, id: 'failed', failed: true, text: 'PRIVATE failed' },
      { ...message, id: 'reserved', attempt: 'already-running', text: 'PRIVATE reserved' },
      { ...message, id: 'dismissed', dismissed: true, text: 'PRIVATE dismissed' },
      { ...message, id: 'next', to: 'c', text: 'For Lee only' },
      message,
      handoff,
    ],
  }
  const show = (changes = {}) =>
    page.evaluate(
      (args) => window.show(args),
      [
        { ...p, ...changes },
        { kind: 'task', id: task.id },
      ],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: edit ? /^Assign to/ : 'Reassign to' })
  const summary = page.locator('summary').filter({ hasText: 'Queued messages for' })
  const queue = page.getByRole('region', { name: /^Queued messages for/ })
  const events = () => page.evaluate(() => window.events)
  await show()
  await button(edit ? 'Edit' : 'Reassign').click()
  assert.equal(await summary.count(), 0)
  await select.selectOption('b')
  return { p, page, show, button, summary, queue, events, select }
}

test('Reassign previews only ready messages in dispatch order and inspects receipts without sending or losing a draft', async (t) => {
  const ui = await setup(t, false)
  if (!ui) return
  const { p, page, show, button, summary, queue, events } = ui
  await page.getByText('Add continuation note', { exact: true }).click()
  const remaining = page.getByRole('textbox', { name: 'Remaining work' })
  await remaining.fill('Keep my draft')
  assert.equal(await summary.innerText(), 'Queued messages for Ben (2)')
  assert.equal(await queue.count(), 0)
  await summary.press('Enter')
  await queue.waitFor()
  assert.match(
    await queue.innerText(),
    /next task to start or resume.*untrusted references.*queue can change/s,
  )
  const rows = queue.getByRole('article')
  assert.equal(await rows.count(), 2)
  assert.match(await rows.first().innerText(), /1\. Handoff from Lee/)
  assert.match(await rows.first().innerText(), /Separate checkout.*\/draft/)
  assert.match(await rows.last().innerText(), /2\. Message from Ada/)
  assert.deepEqual(await queue.locator('.rd-copy').allTextContents(), [
    handoff.text,
    handoff.files,
    handoff.remaining,
    message.text,
  ])
  assert.doesNotMatch(await queue.textContent(), /For Lee only|PRIVATE/)
  assert.equal(await queue.locator('em,a,button,input').count(), 0)
  await rows.first().getByText('Inspect receipt', { exact: true }).press('Space')
  assert.match(await rows.first().innerText(), /Delivery unconfirmed[\s\S]*queued-handoff/)
  assert.ok(
    await queue.evaluate(
      (el) =>
        el.scrollWidth <= el.clientWidth + 1 &&
        el.getBoundingClientRect().right <= innerWidth &&
        el.scrollHeight > el.clientHeight,
    ),
  )
  // Another task can claim the handoff without changing the message itself.
  const assigned = {
    id: 'claimed',
    worker: 'b',
    title: 'Other task',
    at: 20,
    deps: [],
    status: 'queued',
    evidence: reviewHandoff(p, handoff).evidence,
  }
  await show({ tasks: [...p.tasks, assigned] })
  assert.equal(await summary.innerText(), 'Queued messages for Ben (1)')
  assert.equal(await rows.count(), 1)
  assert.doesNotMatch(await queue.textContent(), /queued-handoff|literal/)
  assert.equal(await remaining.inputValue(), 'Keep my draft')
  assert.deepEqual(await events(), [])
  await button('Reassign task').click()
  const calls = await events()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'reassign')
  assert.equal(calls[0].data.moveNote.remaining, 'Keep my draft')
  assert.doesNotMatch(JSON.stringify(calls), /queued-note|queued-handoff|Second entry|expectedMoveBrief/)
})

test('Edit isolates recipients and hides empty, stale and unavailable queues without touching the draft', async (t) => {
  const ui = await setup(t, true)
  if (!ui) return
  const { page, show, button, summary, queue, events, select } = ui
  const title = page.locator('[name=title]')
  await title.fill('New draft')
  await summary.click()
  await queue.waitFor()
  await select.selectOption('c')
  assert.equal(await summary.innerText(), 'Queued messages for Lee (c) (1)')
  assert.equal(await queue.count(), 0)
  await summary.click()
  await queue.waitFor()
  assert.match(await queue.innerText(), /For Lee only/)
  assert.doesNotMatch(await queue.textContent(), /literal|queued-handoff|Second entry/)
  await queue.getByText('Inspect receipt', { exact: true }).press('Enter')
  assert.match(await queue.innerText(), /Recipient · c/)
  for (const fields of [{ activityStale: true }, { storageHold: { id: 'hold', since: 1 } }]) {
    await show(fields)
    assert.equal(await summary.count(), 0)
    assert.equal(await queue.count(), 0)
    assert.ok(await page.getByText(/Queued messages unverified/).isVisible())
    await show()
    await summary.click()
    await queue.waitFor()
  }
  await select.selectOption('d')
  assert.equal(await summary.count(), 0)
  assert.equal(await queue.count(), 0)
  assert.equal(await title.inputValue(), 'New draft')
  assert.deepEqual(await events(), [])
  await button('Save changes').click()
  const calls = await events()
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'editTask')
  assert.equal(calls[0].data.worker, 'd')
  assert.equal(calls[0].data.title, 'New draft')
  assert.doesNotMatch(JSON.stringify(calls), /For Lee only|queued-note|queued-handoff|expectedMoveBrief/)
})
