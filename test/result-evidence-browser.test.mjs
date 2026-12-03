import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

test('result card compares only the reviewed commits and keeps older checks separate', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const worker = {
    id: 'ari',
    name: 'Ari',
    skin: 1,
    role: 'Developer',
    chat: [],
    cwd: '/checkout/' + 'long-'.repeat(28),
  }
  const before = { branch: 'docs', revision: 'a'.repeat(40), dirty: false }
  const after = { ...before, revision: 'b'.repeat(40), dirty: true }
  const stream = { bytes: 0, digest: 'c'.repeat(64) }
  const check = {
    ...before,
    id: 'check',
    worker: worker.id,
    cwd: worker.cwd,
    name: 'Build',
    source: 'package.json',
    status: 'passed',
    code: 0,
    startedAt: 10,
    endedAt: 20,
    stdout: stream,
    stderr: stream,
  }
  const prior = {
    id: 'first',
    turn: 'turn-1',
    worker: worker.id,
    startedAt: 30,
    endedAt: 40,
    cwd: worker.cwd,
    status: 'completed',
    checkRunId: check.id,
    before,
    after: before,
  }
  const run = {
    ...prior,
    id: 'second',
    turn: 'turn-2',
    startedAt: 50,
    endedAt: 60,
    checkRunId: undefined,
    after,
    concurrent: true,
  }
  const task = {
    id: 'docs',
    title: 'Update docs',
    worker: worker.id,
    expected: 'All examples compile',
    result: 'Done',
    status: 'blocked',
    assignmentVersion: 'new',
    deps: [],
    at: 1,
    review: true,
    checkRuns: [check],
    attempts: [prior, run],
  }
  const issue = {
    id: 'review',
    task: task.id,
    worker: worker.id,
    kind: 'review',
    title: 'Review docs',
    at: 70,
    result: task.result,
  }
  const p = {
    id: 'docs',
    name: 'Docs',
    cwd: '/fixture',
    branch: 'main',
    workers: [worker],
    tasks: [task],
    issues: [issue],
    messages: [],
    events: [],
    notes: [],
  }
  const show = (update = {}) =>
    page.evaluate((data) => window.show([data, { kind: 'issue', id: 'review' }, { projects: [data] }]), {
      ...p,
      ...update,
    })
  const events = () => page.evaluate(() => window.events.splice(0))
  const card = page.getByRole('region', { name: 'Result comparison' })
  const button = (name) => card.getByRole('button', { name, exact: true })
  const diff = button('Compare commits')
  await page.setViewportSize({ width: 320, height: 640 })
  await show()
  await card.locator('summary').filter({ hasText: 'Attempt 2' }).press('Enter')
  const body = await card.innerText()
  for (const fact of [
    task.expected,
    worker.cwd,
    run.turn,
    run.id,
    after.revision,
    'Overlapping work',
    'Excludes local edits',
    'A final check needs a clean commit',
    'Separate task check · Unverified',
    'No linked Preview checks',
  ])
    assert.ok(body.includes(fact), fact)
  assert.doesNotMatch(body, /Passed before work began/)
  assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  await diff.press('Space')
  await button('Open task').press('Enter')
  assert.deepEqual(await events(), [
    { kind: 'git', worker: worker.id, source: before.revision, target: after.revision },
    { kind: 'task', id: task.id },
  ])

  const attempts = (last) => ({ tasks: [{ ...task, attempts: [prior, last] }] })
  await show(attempts({ ...run, checkRunId: check.id }))
  assert.match(await card.innerText(), /Earlier starting check reused/)
  for (const update of [
    attempts({ ...run, after: before }),
    attempts({ ...run, before: { ...before, revision: 'HEAD' } }),
    attempts({ ...run, after: { ...after, error: 'unavailable' } }),
    { issues: [{ ...issue, turn: prior.turn }] },
    { workers: [{ ...worker, cwd: '/other' }] },
    { tasks: [task, { ...task, id: 'other', attempts: [{ ...run, id: 'duplicate-turn' }] }] },
    { tasks: [task, task] },
  ]) {
    await show(update)
    assert.equal(await diff.count(), 0)
    assert.doesNotMatch(await card.innerText(), /Passed before work began/)
  }
  assert.equal(await button('Open task').count(), 0)
  assert.equal(await card.getByText('Goal token usage').count(), 0)

  await t.test('recovery requires the exact interruption, assignment and final reply', async () => {
    const hold = {
      id: 'hold',
      task: task.id,
      worker: worker.id,
      kind: 'interrupted',
      at: run.endedAt,
      closed: 'Recovered for review',
      recoveredReview: issue.id,
    }
    const reply = { id: 'item', role: 'agent', completedReply: true, text: issue.result }
    const owner = { ...worker, codex: 'thread', chat: [reply] }
    const recovered = {
      ...run,
      concurrent: false,
      after: undefined,
      recovery: { task: task.id, thread: owner.codex, version: task.assignmentVersion },
      recoveredAt: issue.at,
      recoveredItem: reply.id,
    }
    const data = { ...attempts(recovered), workers: [owner], issues: [issue, hold] }
    await show(data)
    assert.match(await card.innerText(), /Reply recovered .* attempt 2\./)
    assert.equal(await diff.count(), 0)
    for (const update of [
      { issues: [issue] },
      { issues: [issue, hold, { ...hold, id: 'duplicate' }] },
      { workers: [{ ...owner, codex: 'replacement' }] },
      { workers: [{ ...owner, chat: [{ ...reply, id: 'same-text' }] }] },
      { workers: [{ ...owner, chat: [reply, reply] }] },
      attempts({ ...recovered, recoveredAt: issue.at - 1 }),
      attempts({ ...recovered, after }),
      attempts(run),
    ]) {
      await show({ ...data, ...update })
      assert.match(await card.innerText(), /could not be matched/)
      assert.equal(await diff.count(), 0)
    }
  })

  await t.test(
    'review shows whole-goal usage on demand across owners without exposing message text',
    async () => {
      const previous = { ...worker, id: 'sam', name: 'Sam', accountId: 'default' }
      const current = { ...worker, accountId: 'work' }
      const moved = {
        ...task,
        attempts: [
          { ...prior, worker: previous.id, accountId: previous.accountId },
          { ...run, accountId: current.accountId },
        ],
        checkRuns: [{ ...check, worker: previous.id }],
      }
      const peerRun = { worker: current.id, accountId: current.accountId, status: 'completed' }
      const peer = {
        id: 'discuss',
        from: previous.id,
        to: current.id,
        at: 41,
        text: 'Private discussion',
        kind: 'message',
        state: 'acted',
        usageRoot: 'task:' + task.id,
        attempts: [{ ...peerRun, id: 'peer', turn: 'peer-turn' }],
      }
      const data = {
        workers: [previous, current],
        tasks: [moved],
        messages: [
          peer,
          {
            ...peer,
            id: 'other',
            usageRoot: 'message:other',
            attempts: [{ ...peerRun, id: 'outside', turn: 'other-turn', meter: { tokens: 999 } }],
          },
        ],
        usage: { roots: [{ root: peer.usageRoot, total: 3 }], workers: [], waits: [] },
      }
      const toggle = page.locator('summary').filter({ hasText: 'Goal token usage' })
      const usage = card.getByRole('region', { name: 'Goal token usage' })
      await show(data)
      assert.equal(await toggle.count(), 1)
      assert.equal(await card.locator('[aria-label="Goal token usage"]').count(), 0)
      await toggle.press('Enter')
      assert.match(await usage.innerText(), /Tokens unknown/)
      moved.attempts[0].meter = { tokens: 31 }
      await show(data)
      assert.match(await usage.innerText(), /31 reported tokens \(partial\)/)
      moved.attempts[1].meter = { tokens: 18 }
      peer.attempts[0].meter = { tokens: 5 }
      await show(data)
      const text = await usage.innerText()
      assert.match(text, /54 reported tokens/)
      assert.doesNotMatch(text, /partial|999|Private discussion/i)
      const rows = usage.getByRole('listitem')
      assert.match(await rows.nth(0).innerText(), /Sam.*31 tokens.*Default.*Attempt 1/s)
      assert.match(await rows.nth(1).innerText(), /Ari.*18 tokens.*Attempt 2/s)
      assert.ok(await card.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      assert.ok(await toggle.evaluate((el) => el === document.activeElement))
      await rows
        .nth(0)
        .getByRole('button', { name: /^Open task attempt/ })
        .press('Enter')
      await rows
        .nth(1)
        .getByRole('button', { name: /^Open task attempt/ })
        .press('Enter')
      await usage.getByRole('button', { name: /^Open message receipt/ }).press('Enter')
      assert.deepEqual(await events(), [
        {
          kind: 'task',
          id: task.id,
          tab: 'attempt',
          source: prior.id,
          worker: previous.id,
          expectedRun: { turn: prior.turn, accountId: previous.accountId },
        },
        {
          kind: 'task',
          id: task.id,
          tab: 'attempt',
          source: run.id,
          worker: current.id,
          expectedRun: { turn: run.turn, accountId: current.accountId },
        },
        { kind: 'message', id: peer.id },
      ])
      await toggle.press('Space')
      await card.locator('[aria-label="Goal token usage"]').waitFor({ state: 'detached' })
      await show({ ...data, demo: true })
      assert.equal(await toggle.count(), 0)
      assert.deepEqual(await events(), [])
    },
  )

  await show()
  await page.getByLabel('Request changes').fill('Fix the example')
  await page.getByRole('button', { name: 'Send back', exact: true }).press('Enter')
  assert.deepEqual(await events(), [
    { type: 'resolve', data: { id: issue.id, revise: true, answer: 'Fix the example' } },
  ])
  assert.deepEqual(errors, [])
})
