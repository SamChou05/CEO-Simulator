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
      assert.deepEqual(await rows.getByText(/^Attempt \d+$/).allTextContents(), ['Attempt 2', 'Attempt 1'])
      assert.ok(await fits())
      await rows.filter({ hasText: selected.feedback }).click()
      const panel = issuePanel(selected.issue)
      assert.deepEqual(await calls(), [panel])
      await show(panel)
      const text = await receipt.innerText()
      for (const label of [
        selected === first ? 'Attempt 1' : 'Attempt 2',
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

  // Native turn IDs can repeat after moving the assignment to another account.
  const home = { ...original, accountId: 'default' }
  const work = { ...owner, id: 'work', accountId: 'work' }
  const turn = 'same-native-turn'
  const rounds = [home, work].map((worker, index) => {
    const { attempt, issue, feedback } = index ? second : first
    const offset = index * 10000
    return {
      worker,
      feedback,
      attempt: {
        ...attempt,
        worker: worker.id,
        accountId: worker.accountId,
        turn,
        startedAt: attempt.startedAt + offset,
        endedAt: attempt.endedAt + offset,
      },
      issue: {
        ...issue,
        worker: worker.id,
        turn,
        at: issue.at + offset,
        revisionReceipt: { ...issue.revisionReceipt, turn, at: issue.revisionReceipt.at + offset },
      },
    }
  })
  const moved = {
    ...project,
    workers: [home, work],
    tasks: [
      {
        ...task,
        worker: work.id,
        attempts: [
          ...rounds.map((r) => r.attempt),
          {
            ...latest,
            worker: work.id,
            accountId: work.accountId,
            startedAt: at + 11000,
            endedAt: at + 12000,
          },
        ],
      },
    ],
    issues: [{ ...pending, worker: work.id, at: at + 13000 }, rounds[1].issue, rounds[0].issue],
  }

  await t.test('shared native turn needs a verified account binding for the other worker', async () => {
    const missing = structuredClone(moved)
    delete missing.tasks[0].attempts[1].accountId
    for (const data of [
      { ...moved, workers: [home, { ...work, accountId: 'wrong-account' }] },
      { ...moved, workers: [home, { ...work, accountId: undefined }] },
      missing,
    ]) {
      for (const { issue, feedback } of rounds) {
        await show(issuePanel(issue), data)
        const text = await receipt.innerText()
        assert.ok(text.includes(feedback))
        assert.doesNotMatch(text, /Attempt \d+/)
        assert.equal(await runHistory.count(), 0)
        assert.equal(await commands.count(), 0)
      }
    }
    assert.deepEqual(await calls(), [])
  })

  for (const [index, { issue, worker, attempt, feedback }] of rounds.entries()) {
    await t.test('shared native turn links only to the original ' + worker.accountId + ' run', async () => {
      await show(index ? issuePanel(pending) : { kind: 'task', id: task.id }, moved)
      const summary = page.locator('summary').filter({ hasText: 'Review history (2)' })
      await summary.press('Enter')
      const row = summary.locator('..').getByRole('button').filter({ hasText: feedback })
      const label = 'Attempt ' + (index + 1)
      assert.ok((await row.innerText()).includes(worker.name))
      const history = await row.getByText(/^Attempt \d+$/).allTextContents()
      await row.press('Enter')
      assert.deepEqual(await calls(), [issuePanel(issue)])
      await show(issuePanel(issue), moved)
      const request = await receipt.getByText(/^Attempt \d+$/).allTextContents()
      assert.deepEqual({ history, request }, { history: [label], request: [label] })
      await receipt.getByText('Run history (1)').click()
      const run = receipt.locator('[data-attempt]')
      assert.equal(await run.getAttribute('data-attempt'), attempt.id)
      assert.ok((await run.innerText()).includes(worker.name))
      assert.ok((await run.innerText()).includes(attempt.after.revision))
      await commands.press('Enter')
      assert.deepEqual(await calls(), [
        {
          type: 'attemptCommands',
          data: { task: task.id, worker: worker.id, attempt: attempt.id, turn },
        },
      ])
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
      withAttempts({ ...attempt, recoveredItem: 'old-reply' }, latest),
      withIssue({ turn: latest.turn }),
      withIssue({ at: attempt.endedAt - 1 }),
      withIssue({ revisionReceipt: { ...issue.revisionReceipt, at: at - 1 } }),
      withIssue({ revisionReceipt: { ...issue.revisionReceipt, turn: undefined } }),
      { issues: [...project.issues, { ...issue, id: 'duplicate-claim' }] },
      {
        issues: [
          ...project.issues,
          {
            ...pending,
            id: 'claimed',
            closed: 'Accept result',
            acceptance: { attempt: attempt.id, at, decisions: [] },
          },
        ],
      },
    ]) {
      await show(issuePanel(issue), { ...project, ...changes })
      assert.ok((await receipt.innerText()).includes(feedback))
      assert.doesNotMatch(await receipt.innerText(), /Attempt \d+/)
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
      assert.doesNotMatch(text, /Attempt \d+/)
      assert.ok(!text.includes(task.expected))
      assert.ok(!text.includes(task.result))
      assert.equal(await runHistory.count(), 0)
      assert.equal(await commands.count(), 0)
      assert.deepEqual(await calls(), [])
    },
  )
  await t.test('four identical requests on the accepted result keep the original run numbers', async () => {
    const feedback = 'Retest the offset.'
    const rounds = ['a', 'b', 'd', 'e'].map((id) => revision(id, 'Check case ' + id, feedback))
    // Earlier turns can fail or finish without producing a review.
    const attempts = [
      rounds[0].attempt,
      { ...first.attempt, id: 'failed', turn: 'failed-turn', status: 'failed' },
      rounds[1].attempt,
      rounds[2].attempt,
      { ...first.attempt, id: 'waiting', turn: 'peer-turn' },
      rounds[3].attempt,
      latest,
    ]
    const accepted = {
      ...pending,
      closed: 'Accept result',
      acceptance: { at: pending.at + 100, attempt: latest.id, decisions: [] },
    }
    const data = {
      ...project,
      tasks: [{ ...task, attempts, status: 'completed' }],
      issues: [
        accepted,
        ...rounds.map((r) => r.issue).reverse(),
        { ...first.issue, id: 'other-task', task: 'other' },
        { ...second.issue, id: 'other-kind', kind: 'question' },
      ],
    }
    await show(issuePanel(accepted), data)
    const summary = page.locator('summary').filter({ hasText: 'Review history (4)' })
    await summary.press('Enter')
    const rows = summary.locator('..').getByRole('button')
    assert.equal(await rows.filter({ hasText: feedback }).count(), 4)
    const labels = rows.getByText(/^Attempt \d+$/)
    assert.deepEqual(await labels.allTextContents(), ['Attempt 6', 'Attempt 4', 'Attempt 3', 'Attempt 1'])
    assert.ok(await fits())
    assert.ok(
      await labels.evaluateAll((nodes) =>
        nodes.every((node) => {
          const label = node.getBoundingClientRect()
          const row = node.closest('button').getBoundingClientRect()
          return label.width > 0 && label.left >= row.left && label.right <= row.right
        }),
      ),
    )
    assert.doesNotMatch(await body.textContent(), /Cover midnight|Check the repeated hour/)
    assert.deepEqual(await calls(), [])
    await rows.filter({ hasText: 'Attempt 3' }).press('Enter')
    const target = issuePanel(rounds[1].issue)
    assert.deepEqual(await calls(), [target])
    await show(target, data)
    await receipt.getByText('Attempt 3', { exact: true }).waitFor()
    assert.match(await receipt.innerText(), /Check case b/)
    assert.doesNotMatch(await receipt.innerText(), /Check case [ade]|Latest report/)
    assert.deepEqual(await calls(), [])
  })

  await t.test('unverified rows keep their feedback private to one unambiguous issue', async () => {
    const panel = { kind: 'task', id: task.id }
    const legacy = { ...first.issue, revisionReceipt: undefined }
    const recovered = { ...second.attempt, recoveredAt: at }
    const data = {
      ...project,
      tasks: [{ ...task, attempts: [first.attempt, recovered, latest] }],
      issues: [pending, second.issue, legacy],
    }
    await show(panel, data)
    const summary = page.locator('summary').filter({ hasText: 'Review history (2)' })
    await summary.press('Enter')
    const rows = summary.locator('..').getByRole('button')
    assert.equal(await rows.count(), 2)
    assert.equal(await rows.getByText(/^Attempt \d+$/).count(), 0)
    await rows.filter({ hasText: first.feedback }).press('Enter')
    assert.deepEqual(await calls(), [issuePanel(legacy)])
    // The selected ID now also identifies an unrelated task's review.
    const duplicate = { ...second.issue, id: legacy.id, task: 'other' }
    const conflicted = { ...data, issues: [pending, legacy, duplicate] }
    await show(issuePanel(legacy), conflicted)
    await page.getByText(/revision request is ambiguous/).waitFor()
    assert.doesNotMatch(await body.textContent(), /Cover midnight|Check the repeated hour/)
    await show(panel, conflicted)
    assert.equal(await page.locator('summary').filter({ hasText: 'Review history' }).count(), 0)
    assert.deepEqual(await calls(), [])
  })
  assert.deepEqual(errors, [])
})
