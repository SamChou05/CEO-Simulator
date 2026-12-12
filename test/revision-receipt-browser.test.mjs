import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const at = Date.parse('2026-05-24T18:15:06Z')
const original = { id: 'writer', name: 'Rae', role: 'Developer', skin: 1, chat: [] }
const owner = { ...original, id: 'reviewer', name: 'Quinn', role: 'Reviewer' }

// Neither the report, owner nor timestamp distinguishes these two revisions.
function revision(id, expected, feedback) {
  const attempt = {
    id: 'attempt-' + id,
    turn: 'turn-' + id,
    worker: original.id,
    cwd: '/fixture',
    startedAt: at - 5000,
    endedAt: at - 1000,
    status: 'completed',
    before: { revision: '0'.repeat(40), dirty: false },
    after: { revision: id.repeat(40), dirty: false },
  }
  const issue = {
    id: 'review-' + id,
    task: 'offset',
    worker: original.id,
    kind: 'review',
    title: 'Review the calendar update',
    at,
    reason: 'Confirm the timezone before approval. ' + expected,
    result: 'The offset checks passed.',
    closed: 'Changes requested · ' + feedback,
    revisionReceipt: { at: at + 100, expected, attempt: attempt.id, turn: attempt.turn },
  }
  return { issue, attempt, feedback }
}

const first = revision('a', 'Verify the local offset.', 'Cover midnight in UTC.')
const second = revision('b', 'Report the UTC offset.', 'Check the repeated hour.')
const latest = {
  ...second.attempt,
  id: 'latest',
  turn: 'current-turn',
  worker: owner.id,
  startedAt: at + 500,
  endedAt: at + 2000,
  after: { revision: 'c'.repeat(40), dirty: true },
}
const task = {
  id: first.issue.task,
  title: 'Updated assignment',
  worker: owner.id,
  at: at - 10000,
  status: 'blocked',
  deps: [],
  review: true,
  expected: 'New acceptance criteria.',
  result: 'Latest report from the new owner.',
  assignmentVersion: 'v3',
  attempts: [first.attempt, second.attempt, latest],
}
const pending = {
  id: 'active-review',
  task: task.id,
  worker: owner.id,
  kind: 'review',
  title: 'Review the new result',
  at: at + 3000,
  result: task.result,
  reason: task.expected,
}
const project = {
  id: 'calendar',
  name: 'Calendar',
  cwd: '/fixture',
  branch: 'main',
  workers: [original, owner],
  events: [],
  messages: [],
  notes: [],
  tasks: [task],
  issues: [
    pending,
    second.issue,
    first.issue,
    { ...pending, id: 'other-review', task: 'other', closed: 'Changes requested · Another task' },
    { ...pending, id: 'other-kind', kind: 'question', closed: 'Changes requested · Another question' },
    { ...pending, id: 'accepted', closed: 'Accept result' },
    { ...pending, id: 'cancelled', closed: 'Task cancelled' },
  ],
}

test('a revision request keeps its own outcome, report, feedback and command evidence', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 680 })
  await page.evaluate(() => {
    window.calls = []
    window.events.push = (event) => {
      window.calls.push(event)
      if (event.type !== 'attemptCommands') return
      const { worker, ...scope } = event.data
      const command = 'node --test calendar.test.mjs'
      return {
        ...event.data,
        more: false,
        commands: [
          {
            id: 'event',
            ref: 'item-1',
            at: Date.parse('2026-05-24T18:15:03Z'),
            worker,
            kind: 'command',
            text: 'Command finished',
            detail: command + '\nOutput for ' + scope.turn,
            commandReceipt: { ...scope, exitCode: 0, commandLength: command.length, truncated: false },
          },
        ],
      }
    }
  })
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const show = (panel, data = project) =>
    page.evaluate(
      (args) => {
        document.querySelector('.shade').className = 'shade panel-' + args[1].kind
        window.show(args)
      },
      [data, panel],
    )
  const issuePanel = (issue) => ({ kind: 'issue', id: issue.id })
  const receipt = page.getByRole('region', { name: 'Revision request' })
  const body = page.locator('.rd-body')
  const fits = () =>
    body.evaluate(
      (el) => el.scrollWidth <= el.clientWidth + 1 && el.getBoundingClientRect().right <= innerWidth + 1,
    )
  const runHistory = page.locator('summary').filter({ hasText: /Run history/ })
  const commands = page.locator('button').filter({ hasText: 'View commands' })

  for (const [entry, selected, sibling, theme] of [
    [{ kind: 'task', id: task.id }, first, second, 'light'],
    [issuePanel(pending), second, first, 'dark'],
  ]) {
    await t.test(entry.kind + ' history opens the selected revision after reassignment', async () => {
      await page.evaluate((mode) => {
        document.documentElement.dataset.theme = mode
      }, theme)
      await show(entry)
      const summary = page.locator('summary').filter({ hasText: /Review history\s*\(2\)/ })
      await summary.press('Enter')
      const rows = summary.locator('..').getByRole('button')
      assert.equal(await rows.count(), 2)
      assert.ok(await fits())
      await rows.filter({ hasText: selected.feedback }).click()
      const panel = issuePanel(selected.issue)
      assert.deepEqual(await calls(), [panel])
      await show(panel)
      const text = await receipt.innerText()
      for (const label of [
        'Expected outcome',
        'Worker report',
        'Changes requested',
        selected.issue.revisionReceipt.expected,
        selected.issue.result,
        selected.feedback,
      ])
        assert.ok(text.includes(label), label)
      for (const other of [
        sibling.issue.revisionReceipt.expected,
        sibling.feedback,
        task.expected,
        task.result,
      ])
        assert.ok(!text.includes(other), other)
      assert.equal(await runHistory.count(), 1)
      await receipt.getByText(/Run history\s*\(1\)/).click()
      const history = await receipt.innerText()
      assert.ok(history.includes(selected.attempt.after.revision))
      assert.ok(!history.includes(sibling.attempt.after.revision))
      assert.ok(!history.includes(latest.after.revision))
      assert.equal(await commands.count(), 1)
      assert.deepEqual(await calls(), [])
      await commands.press('Enter')
      await receipt.locator('summary').filter({ hasText: 'Exit 0' }).click()
      await receipt.getByText('Output for ' + selected.attempt.turn, { exact: true }).waitFor()
      assert.deepEqual(await calls(), [
        {
          type: 'attemptCommands',
          data: {
            task: task.id,
            worker: original.id,
            attempt: selected.attempt.id,
            turn: selected.attempt.turn,
          },
        },
      ])
      assert.doesNotMatch(await receipt.innerText(), /current-turn/)
      assert.ok(await fits())
      assert.equal(await page.getByRole('button', { name: 'Accept result' }).count(), 0)
      assert.equal(await page.getByRole('button', { name: 'Send back' }).count(), 0)
    })
  }

  await t.test('a stale, missing or ambiguous run cannot keep the previous commands visible', async () => {
    const { issue, attempt, feedback } = second
    const withAttempts = (...attempts) => ({ tasks: [{ ...task, attempts }] })
    const withIssue = (changes) => ({ issues: [pending, { ...issue, ...changes }, first.issue] })
    for (const changes of [
      withAttempts(first.attempt, latest),
      withAttempts(...task.attempts, attempt),
      withAttempts({ ...attempt, worker: owner.id }, latest),
      withAttempts({ ...attempt, turn: 'another-turn' }, latest),
      withAttempts({ ...attempt, status: 'interrupted' }, latest),
      withAttempts({ ...attempt, recoveredAt: at }, latest),
      withIssue({ turn: latest.turn }),
      withIssue({ at: attempt.endedAt - 1 }),
      withIssue({ revisionReceipt: { ...issue.revisionReceipt, at: at - 1 } }),
      withIssue({ revisionReceipt: { ...issue.revisionReceipt, turn: undefined } }),
      { issues: [...project.issues, { ...issue, id: 'duplicate-claim' }] },
    ]) {
      await show(issuePanel(issue), { ...project, ...changes })
      assert.ok((await receipt.innerText()).includes(feedback))
      assert.equal(await runHistory.count(), 0)
      assert.equal(await commands.count(), 0)
      assert.doesNotMatch(await body.textContent(), /Output for|current-turn/)
    }
    assert.deepEqual(await calls(), [])
  })

  await t.test(
    'legacy feedback uses the issue reason and never guesses a run from matching text or time',
    async () => {
      const { revisionReceipt, ...issue } = first.issue
      await show(issuePanel(issue), { ...project, issues: [pending, issue] })
      const text = await receipt.innerText()
      for (const value of [issue.reason, issue.result, first.feedback]) assert.ok(text.includes(value))
      assert.ok(!text.includes(task.expected))
      assert.ok(!text.includes(task.result))
      assert.equal(await runHistory.count(), 0)
      assert.equal(await commands.count(), 0)
      assert.deepEqual(await calls(), [])
    },
  )
  assert.deepEqual(errors, [])
})
