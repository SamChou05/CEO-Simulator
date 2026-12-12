import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const sender = { id: 'w1', name: 'Ada', role: 'Engineer', skin: 0, chat: [] }
const owner = { id: 'w2', name: 'Rae', role: 'Reviewer', skin: 1, chat: [] }
const other = { ...owner, id: 'w3' }
const message = {
  id: 'handoff-1',
  kind: 'handoff',
  from: sender.id,
  createdByUser: true,
  to: owner.id,
  text: 'Fixed </result> 🧭\n**Check** the offset.',
  files: 'src/date.ts',
  remaining: 'Try the "repeat hour" fixture.',
  at: 100,
  receivedAt: 101,
  state: 'received',
}
const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  workers: [sender, other, owner],
  messages: [message],
  notes: [],
  tasks: [],
  events: [],
  issues: [],
}
const title = 'Verify the fallback transition'
const { id, from, to, at, createdByUser, text, remaining, files } = message
const evidence = {
  kind: 'handoff',
  edited: false,
  text: JSON.stringify({ result: text, remaining, files }, null, 2),
  source: { project: project.id, message: id, from, to, at, createdByUser, task: null, replyTo: null },
}

test('handoff assignments preserve the exact source and intended recipient', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const show = (panel, data) => page.evaluate((args) => window.show(args), [data, panel])
  const incoming = (m, workers = project.workers) =>
    show({ kind: 'message', id: m.id }, { ...project, workers, messages: [m] })
  const events = () => page.evaluate(() => window.receipts.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const goal = page.getByRole('textbox', { name: 'Goal', exact: true })
  const assign = button('Assign task')
  let original
  await page.evaluate(() => {
    window.receipts = []
    let fail = true
    window.events.push = (event) => {
      window.receipts.push(event)
      if (event.type === 'task' && fail) {
        fail = false
        throw new Error('Receipt lost')
      }
      return event.data?.key
    }
  })
  async function review(m) {
    await incoming(m)
    await button('Prepare assignment').press('Enter')
    assert.equal(await goal.inputValue(), '')
    await goal.fill(title)
    await button('Review assignment').press('Enter')
    await assign.waitFor()
  }

  await t.test(
    'phone keyboard review sends only the chosen handoff and retries the same request',
    async () => {
      await page.setViewportSize({ width: 320, height: 680 })
      await review(message)
      const body = page.locator('.rd-body')
      const reference = page.getByRole('group', { name: 'Handoff reference' })
      assert.deepEqual(await reference.locator('.rd-copy').allTextContents(), [text, remaining, files])
      assert.match(await body.innerText(), /You for Ada/)
      assert.match(await body.innerText(), /Rae/)
      assert.ok(await body.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.deepEqual(await events(), [])
      await assign.press('Enter')
      const [first, ...rest] = await events()
      assert.deepEqual(rest, [])
      assert.equal(first.type, 'task')
      original = first.data
      const { key, expectedHandoff, ...data } = first.data
      assert.ok(key && key !== id)
      assert.ok(expectedHandoff)
      assert.deepEqual(data, { title, review: false, worker: to, evidence })
      await assign.press('Enter')
      assert.deepEqual(
        (await events()).filter((event) => event.type),
        [first],
      )
    },
  )

  await t.test('a pending, withdrawn or failed delivery cannot silently become a task', async () => {
    const prepare = button('Prepare assignment')
    for (const change of [
      { state: 'sent', defer: true },
      { state: 'sent', dismissed: true, withdrawnAt: 104 },
      { failed: true },
      { dismissed: true },
      { kind: 'message' },
    ]) {
      await incoming({ ...message, id: 'unavailable', ...change })
      assert.ok(!(await prepare.isVisible()) || (await prepare.isDisabled()))
    }
    assert.deepEqual(await events(), [])
  })

  await t.test('a changed source or recipient invalidates review without discarding the goal', async () => {
    for (const [index, change] of [{ files: 'other.ts' }, { to: other.id }, {}].entries()) {
      const m = { ...message, id: 'new-' + index, state: 'acted', actedAt: 110, result: 'Private notes' }
      await review(m)
      const changed = { ...owner, role: 'Designer', cwd: '/elsewhere' }
      await incoming({ ...m, ...change }, index === 2 ? [sender, other, changed] : project.workers)
      assert.equal(await assign.count(), 0)
      assert.equal(await goal.inputValue(), title)
      assert.ok(await goal.isEditable())
    }
    assert.deepEqual(await events(), [])
  })

  await t.test('a stale draft never redirects to a new owner or silently revives confirmation', async () => {
    const m = { ...message, id: 'composing' }
    await show({ kind: 'message', id: m.id }, { ...project, messages: [m], defaultReview: true })
    await button('Prepare assignment').click()
    const reviewResult = page.getByRole('checkbox', { name: /Ask me to review/ })
    assert.ok(await reviewResult.isChecked())
    await reviewResult.uncheck()
    await goal.fill(title)
    await button('Review assignment').click()
    await button('Edit goal').click()
    assert.equal(await goal.inputValue(), title)
    assert.ok(!(await reviewResult.isChecked()))
    await incoming({ ...m, to: other.id })
    assert.ok(await button('Review updated handoff').isDisabled())
    assert.equal(await goal.inputValue(), title)
    await incoming(m)
    await button('Review updated handoff').click()
    assert.ok(await assign.isVisible())
    await incoming({ ...m, state: 'acted', actedAt: 120, result: 'SECRET' })
    await incoming(m)
    assert.equal(await assign.count(), 0)
    assert.ok(await button('Review updated handoff').isVisible())
    await button('Cancel').click()
    await incoming({ ...message, id: 'oversized', text: '<'.repeat(17000) })
    await button('Prepare assignment').click()
    await goal.fill(title)
    await button('Review assignment').click()
    assert.match(await page.getByRole('alert').innerText(), /96 KiB/)
    assert.equal(await assign.count(), 0)
    assert.deepEqual(await events(), [])
  })

  await t.test('another tab creating work revokes approval and links directly to the new task', async () => {
    await review(message)
    const task = { id: 'already-assigned', title, worker: to, status: 'queued', deps: [], evidence, at: 140 }
    await show({ kind: 'message', id }, { ...project, tasks: [task] })
    assert.equal(await assign.count(), 0)
    assert.equal(await goal.inputValue(), title)
    await page.getByRole('button', { name: /Assigned · Verify the fallback/ }).click()
    assert.deepEqual(await events(), [{ kind: 'task', id: task.id }])
    await goal.fill('Verify a new goal')
    await button('Review updated handoff').click()
    assert.ok(await button('Assign another task').isVisible())
    assert.deepEqual(await events(), [])
    await button('Assign another task').click()
    const [next] = await events()
    assert.equal(next.data.title, 'Verify a new goal')
    assert.notEqual(next.data.key, original.key)
    assert.notEqual(next.data.expectedHandoff, original.expectedHandoff)
    assert.deepEqual(next.data.evidence, original.evidence)
  })

  await t.test('the source link requires an exact match, and reuse drops the locked reference', async () => {
    await page.evaluate(() => (document.querySelector('.shade').className = 'shade panel-task'))
    const task = { id: 'follow', title, worker: to, status: 'queued', deps: [], evidence, at: 200 }
    const p = { ...project, tasks: [task] }
    const panel = { kind: 'task', id: task.id }
    const workers = project.workers.map((w) => (w.id === to ? { ...w, name: 'Long name'.repeat(16) } : w))
    await show(panel, { ...p, workers })
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.setViewportSize({ width: 1080, height: 800 })
    await show(panel, p)
    await page.locator('summary').filter({ hasText: 'Reference' }).press('Enter')
    const original = button('Open original handoff')
    await original.press('Enter')
    assert.deepEqual(await events(), [{ kind: 'message', id }])
    await show(panel, { ...p, messages: [{ ...message, remaining: 'Replaced' }] })
    assert.equal(await original.count(), 0)
    assert.equal(await button('Reassign').count(), 0)
    await button('Cancel task').click()
    await button('Confirm cancellation').click()
    const [cancel] = await events()
    assert.equal(cancel.type, 'cancel')
    assert.equal(cancel.data.id, task.id)
    await show({ ...panel, tab: 'edit' }, p)
    assert.ok(await page.getByLabel('Assign to').isDisabled())
    assert.equal(await button('Remove reference').count(), 0)
    assert.equal(await page.locator('[name=evidence]').isEditable(), false)
    await show(panel, p)
    await button('Reuse task').click()
    await show((await events())[0], p)
    assert.equal(await page.locator('[name=evidence]').count(), 0)
    await assign.click()
    const [copy] = await events()
    assert.equal(copy.type, 'task')
    assert.equal(copy.data.evidence, undefined)
  })
  assert.deepEqual(errors, [])
})
