import assert from 'node:assert/strict'
import test from 'node:test'
import { newTask } from '../server/assignments.mjs'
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
  const expected = page.getByRole('textbox', { name: 'Expected result', exact: true })
  const addExpected = button('Add expected result')
  const assign = button('Assign task')
  const useRemaining = button('Use remaining work')
  const deferred = { ...message, id: 'deferred', state: 'sent', receivedAt: undefined, defer: true }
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
  async function review(m, outcome) {
    await incoming(m)
    await button('Prepare assignment').press('Enter')
    assert.equal(await goal.inputValue(), '')
    await goal.fill(title)
    if (outcome) {
      assert.equal(await expected.count(), 0)
      await addExpected.press('Enter')
      assert.ok(await expected.evaluate((el) => document.activeElement === el))
      await expected.fill(outcome)
    }
    await button('Review assignment').press('Enter')
    await assign.waitFor()
  }

  await t.test(
    'phone keyboard review sends only the chosen handoff and retries the same request',
    async () => {
      await page.setViewportSize({ width: 320, height: 680 })
      const outcome = 'Report all five test outcomes.\nInclude the date and timezone.'
      await review(message, '   ' + outcome + '  ')
      const body = page.locator('.rd-body')
      const reference = page.getByRole('group', { name: 'Handoff reference' })
      assert.deepEqual(await reference.locator('.rd-copy').allTextContents(), [text, remaining, files])
      assert.match(await body.innerText(), /You for Ada/)
      assert.match(await body.innerText(), /Rae/)
      const form = page.getByRole('region', { name: 'Task from handoff' })
      await form.getByText('Expected result · ' + outcome, { exact: true }).waitFor()
      assert.match(await form.innerText(), /Reviewer · w2/)
      assert.doesNotMatch(await form.innerText(), /Ada · w1/)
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
      assert.deepEqual(data, { title, expected: outcome, review: false, worker: to, evidence })
      await button('Edit goal').click()
      assert.equal(await expected.inputValue(), '   ' + outcome + '  ')
      await button('Review assignment').click()
      await assign.press('Enter')
      assert.deepEqual(
        (await events()).filter((event) => event.type),
        [first],
      )
    },
  )

  await t.test('a queued handoff needs an explicit goal, review and single assignment', async () => {
    await incoming(deferred)
    await button('Prepare assignment').press('Enter')
    assert.equal(await goal.inputValue(), '')
    assert.ok(await button('Review assignment').isDisabled())
    await goal.fill('My own instructions')
    assert.ok(await useRemaining.isDisabled())
    await incoming(deferred)
    assert.equal(await goal.inputValue(), 'My own instructions')
    await goal.fill('')
    await useRemaining.press('Enter')
    assert.equal(await goal.inputValue(), remaining)
    assert.ok(await goal.evaluate((el) => document.activeElement === el))
    assert.equal(await assign.count(), 0)
    const revised = remaining + ' Run only the focused test.'
    await goal.fill(revised)
    await addExpected.click()
    await expected.fill('   ')
    await button('Review assignment').press('Enter')
    const form = page.getByRole('region', { name: 'Task from handoff' })
    assert.match(await form.innerText(), /Other queued tasks won’t receive it/)
    assert.match(await form.innerText(), /sends the handoff when this task starts/)
    assert.doesNotMatch(await form.innerText(), /receipt stays unchanged/)
    assert.doesNotMatch(await form.innerText(), /Expected result/)
    assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.deepEqual(await events(), [])
    await assign.press('Enter')
    const [create, ...extra] = await events()
    assert.deepEqual(extra, [])
    assert.equal(create.type, 'task')
    assert.equal(create.data.worker, to)
    assert.equal(create.data.title, revised)
    assert.ok(!Object.hasOwn(create.data, 'expected'))
    assert.equal(create.data.evidence.source.message, deferred.id)
    assert.equal(create.data.evidence.text, evidence.text)
    assert.ok(create.data.expectedHandoff)
    assert.equal(await assign.count(), 0)
    assert.equal(await button('Prepare assignment').count(), 0)
    await button('Open assigned task').waitFor()
    const task = {
      id: create.data.key,
      worker: to,
      title: revised,
      status: 'queued',
      deps: [],
      at: 132,
      evidence: create.data.evidence,
    }
    await show({ kind: 'message', id: deferred.id }, { ...project, tasks: [task], messages: [deferred] })
    assert.equal(await button('Prepare assignment').count(), 0)
    assert.deepEqual(await events(), [])
  })

  await t.test(
    'the reviewed handoff supplies the Inbox comparison without changing its reference',
    async () => {
      const m = { ...deferred, id: 'audit' }
      const panel = { kind: 'message', id: m.id }
      const p = { ...project, messages: [m] }
      const outcome = 'Report the exact UTC offset and test count.'
      await show(panel, p)
      await button('Prepare assignment').click()
      await useRemaining.click()
      await page.getByRole('checkbox', { name: /Ask me to review/ }).check()
      assert.equal(await expected.inputValue(), '')
      await expected.fill('  ' + outcome + ' ')
      await button('Review assignment').click()
      await assign.click()
      const [action] = await events()
      const task = newTask(p, owner, { type: action.type, ...action.data })
      assert.ok(task.review)
      assert.equal(task.expected, outcome)
      assert.equal(task.evidence.text, evidence.text)

      const issue = {
        id: 'review',
        kind: 'review',
        title: 'Review the date fix',
        task: task.id,
        worker: task.worker,
        at: 160,
        reason: task.expected,
        result: 'UTC-7. Five tests passed.',
      }
      const result = {
        ...p,
        messages: [{ ...m, state: 'received', receivedAt: 121 }],
        tasks: [{ ...task, status: 'blocked', result: issue.result }],
        issues: [issue],
      }
      await show(panel, result)
      await button('Prepare assignment').click()
      await addExpected.click()
      assert.equal(await expected.inputValue(), '')
      await show({ kind: 'issue', id: issue.id }, result)
      const comparison = page.getByRole('region', { name: 'Result comparison' })
      await comparison.getByText(outcome, { exact: true }).waitFor()
      await comparison.getByText(issue.result, { exact: true }).waitFor()
      assert.deepEqual(await events(), [])
    },
  )

  await t.test('a live change cannot replace a pending copy or reuse an approved goal', async () => {
    const m = { ...deferred, id: 'revise' }
    await incoming(m)
    await button('Prepare assignment').click()
    await useRemaining.focus()
    await page.keyboard.down('Space')
    const revised = { ...m, remaining: 'New instructions' }
    await incoming(revised)
    await page.keyboard.up('Space')
    assert.equal(await goal.inputValue(), '')
    await useRemaining.click()
    assert.equal(await goal.inputValue(), revised.remaining)
    await button('Review updated handoff').click()
    await assign.waitFor()
    await incoming({ ...revised, state: 'received', receivedAt: 120 })
    assert.equal(await assign.count(), 0)
    assert.equal(await goal.inputValue(), revised.remaining)
    await button('Review updated handoff').click()
    assert.match(await page.locator('.rd-body').innerText(), /receipt stays unchanged/)
    await button('Edit goal').click()
    await goal.fill('')
    await useRemaining.click()
    assert.equal(await goal.inputValue(), revised.remaining)
    await incoming({ ...revised, state: 'acted', actedAt: 122, result: 'Not part of the goal' })
    await goal.fill('')
    await useRemaining.click()
    assert.equal(await goal.inputValue(), revised.remaining)
    assert.deepEqual(await events(), [])
  })

  await t.test(
    'a reservation in another tab revokes confirmation and preserves the unsent draft',
    async () => {
      await review(deferred)
      const task = {
        id: 'another-tab',
        title: 'Run a different check',
        worker: to,
        status: 'queued',
        deps: [],
        at: 140,
        evidence: { ...evidence, source: { ...evidence.source, message: deferred.id } },
      }
      await show({ kind: 'message', id: deferred.id }, { ...project, tasks: [task], messages: [deferred] })
      assert.equal(await assign.count(), 0)
      assert.match(await page.getByRole('alert').innerText(), /Another assignment has reserved/)
      assert.equal(await goal.inputValue(), title)
      assert.ok(await button('Review updated handoff').isDisabled())
      assert.deepEqual(await events(), [])
    },
  )

  await t.test(
    'an unavailable delivery cannot become a task and blank remaining work stays blank',
    async () => {
      const prepare = button('Prepare assignment')
      for (const change of [
        { state: 'sent', receivedAt: undefined },
        { ...deferred, attempt: 'reserved' },
        { ...deferred, dismissed: true },
        { ...deferred, failed: true },
        { state: 'sent', dismissed: true, withdrawnAt: 104 },
        { failed: true },
        { dismissed: true },
        { kind: 'message' },
      ]) {
        await incoming({ ...message, id: 'unavailable', ...change })
        assert.ok(!(await prepare.isVisible()) || (await prepare.isDisabled()))
      }
      await incoming({ ...deferred, id: 'no-goal', remaining: ' ' })
      await prepare.click()
      assert.equal(await useRemaining.count(), 0)
      assert.equal(await goal.inputValue(), '')
      assert.deepEqual(await events(), [])
    },
  )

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
    assert.equal(await expected.inputValue(), '')
    const outcome = 'Confirm the duplicate hour is handled correctly.'
    await expected.fill(outcome)
    await reviewResult.uncheck()
    assert.equal(await expected.inputValue(), outcome)
    await goal.fill(title)
    await button('Review assignment').click()
    await button('Edit goal').click()
    assert.equal(await goal.inputValue(), title)
    assert.equal(await expected.inputValue(), outcome)
    assert.ok(!(await reviewResult.isChecked()))
    await incoming({ ...m, to: other.id })
    assert.ok(await button('Review updated handoff').isDisabled())
    assert.equal(await goal.inputValue(), title)
    assert.equal(await expected.inputValue(), outcome)
    await incoming(m)
    await button('Review updated handoff').click()
    assert.ok(await assign.isVisible())
    await incoming({ ...m, state: 'acted', actedAt: 120, result: 'SECRET' })
    await incoming(m)
    assert.equal(await assign.count(), 0)
    assert.ok(await button('Review updated handoff').isVisible())
    assert.equal(await expected.inputValue(), outcome)
    await button('Cancel').click()
    await button('Prepare assignment').click()
    assert.equal(await expected.count(), 0)
    await addExpected.click()
    assert.equal(await expected.inputValue(), '')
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
