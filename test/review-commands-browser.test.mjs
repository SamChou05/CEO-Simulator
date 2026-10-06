import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const scope = { task: 'fix-offset', worker: 'reviewer', attempt: 'run-2', turn: 'turn-2' }
const attempt = {
  id: scope.attempt,
  worker: scope.worker,
  turn: scope.turn,
  cwd: '/fixture',
  status: 'completed',
  startedAt: 50,
  endedAt: 100,
  shared: true,
  after: { branch: 'main', revision: 'b'.repeat(40), dirty: true },
}
const earlier = { ...attempt, id: 'run-1', turn: 'turn-1', startedAt: 10, endedAt: 40 }

function review(id, { latest = attempt, task, issue } = {}) {
  const result = 'The calendar test passed.'
  return {
    id,
    name: 'Calendar',
    branch: 'main',
    cwd: attempt.cwd,
    workers: [{ id: scope.worker, name: 'Rae', role: 'Reviewer', skin: 0, chat: [] }],
    events: [],
    messages: [],
    notes: [],
    tasks: [
      {
        id: scope.task,
        title: 'Check the timezone offset',
        expected: 'Verify both offsets.',
        worker: scope.worker,
        result,
        at: 1,
        status: 'blocked',
        review: true,
        deps: [],
        assignmentVersion: 'v2',
        attempts: [earlier, latest],
        ...task,
      },
    ],
    issues: [
      {
        id: 'review',
        task: scope.task,
        worker: scope.worker,
        title: 'Review the offset fix',
        kind: 'review',
        result,
        at: 120,
        ...issue,
      },
    ],
  }
}

function log(at, exitCode, command, output, target = scope) {
  const { worker, ...source } = target
  return {
    id: 'command-' + at,
    at,
    worker,
    kind: 'command',
    text: exitCode === 0 ? 'Command finished' : 'Command failed',
    ref: 'item-' + at,
    detail: command + '\n' + output,
    commandReceipt: { ...source, exitCode, commandLength: command.length, truncated: false },
  }
}

test('Inbox command evidence belongs to the reviewed turn and opens only on demand', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const show = (p) => page.evaluate((data) => window.show([data, { kind: 'issue', id: 'review' }]), p)
  const verification = page.getByRole('region', { name: 'Verification' })
  const view = verification.getByRole('button', { name: 'View commands', exact: true })
  const retry = verification.getByRole('button', { name: 'Retry', exact: true })
  const rows = verification.locator('summary').filter({ hasText: /Exit / })
  const accept = page.getByRole('button', { name: 'Accept result', exact: true })
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const open = async (target = scope, button = view) => {
    await button.press('Enter')
    assert.deepEqual(await calls(), [{ type: 'attemptCommands', data: target }])
  }
  const respond = (data, index = 0) =>
    page.evaluate(
      ([result, i]) => {
        const [read] = window.pending.splice(i, 1)
        if (!result) read.reject(new Error('History unavailable'))
        else read.resolve(result)
      },
      [data, index],
    )
  await page.evaluate(() => {
    window.calls = []
    window.pending = []
    window.events.push = (event) => {
      window.calls.push(event)
      if (event.type !== 'attemptCommands') return
      const read = Promise.withResolvers()
      window.pending.push(read)
      return read.promise
    }
  })

  await t.test('recovered, mismatched and ambiguous reviews never query command history', async () => {
    for (const changes of [
      { latest: { ...attempt, recoveredAt: 108 } },
      { latest: { ...attempt, worker: 'unrelated' } },
      { latest: { ...attempt, status: 'interrupted' } },
      { latest: { ...attempt, endedAt: 130 } },
      { task: { attempts: [attempt, attempt] } },
      { issue: { result: 'Another result' } },
      { issue: { turn: earlier.turn } },
    ]) {
      await show(review('unavailable', changes))
      assert.equal(await view.count(), 0)
    }
    assert.deepEqual(await calls(), [])
  })

  await t.test('another account using this native turn keeps its own evidence and review', async () => {
    const p = review('paired')
    const peer = { ...p.workers[0], id: 'peer', accountId: 'work' }
    p.workers.push(peer)
    const other = { ...attempt, id: 'other-run', worker: peer.id, accountId: peer.accountId }
    p.tasks.push({ ...p.tasks[0], id: 'other-task', worker: peer.id, attempts: [other] })
    await show(p)
    await open()
    await respond({ ...scope, commands: [log(80, 0, 'npm test', 'Reviewed here')], more: false })
    await rows.first().waitFor()
    assert.ok(await accept.isEnabled())
    assert.doesNotMatch(await verification.textContent(), /Reviewed here/)
    await rows.first().press('Enter')
    await verification.getByText('Reviewed here', { exact: true }).waitFor()
    await show({ ...p, workers: [p.workers[0], { ...peer, accountId: 'default' }] })
    await rows.first().waitFor({ state: 'detached' })
    assert.equal(await view.count(), 0)
    assert.doesNotMatch(await verification.textContent(), /Reviewed here/)
  })

  await t.test(
    'keyboard inspection keeps output private, preserves line breaks and allows approval on mobile',
    async () => {
      await page.setViewportSize({ width: 320, height: 680 })
      const command = 'printf "🌐"\nnode --test calendar.test.mjs'
      const output = '<a href="/fake">literal output</a>\n' + 'a'.repeat(420)
      const commands = [
        log(90, 0, command, output),
        log(80, 1, 'npm test', 'previous failure'),
        log(70, null, 'npm run build', 'unknown status'),
      ]
      commands[2].commandReceipt.truncated = true
      await show({ ...review('phone'), events: commands })
      await view.waitFor()
      assert.deepEqual(await calls(), [])
      assert.doesNotMatch(
        await verification.textContent(),
        /calendar.test|literal output|previous failure|npm/,
      )
      await open()
      await respond({ ...scope, commands, more: true })
      await rows.nth(2).waitFor()
      assert.match(await verification.innerText(), /Latest 3 commands/)
      assert.deepEqual(
        (await rows.allInnerTexts()).map((s) => s.match(/Exit (0|1|unknown)/)?.[1]),
        ['0', '1', 'unknown'],
      )
      assert.doesNotMatch(await verification.textContent(), /literal output|previous failure|unknown status/)
      const flagged = verification.getByRole('checkbox', { name: 'Only nonzero or unknown exits (2)' })
      await flagged.check()
      assert.equal(await rows.count(), 2)
      assert.doesNotMatch(await verification.textContent(), /calendar.test/)
      await flagged.uncheck()
      await rows.first().press('Enter')
      const detail = verification.locator('details[open]').filter({ hasText: 'literal output' })
      await detail.waitFor()
      assert.deepEqual(await detail.locator('code').allTextContents(), [command, output])
      assert.equal(await detail.locator('a').count(), 0)
      assert.doesNotMatch(await verification.textContent(), /previous failure|unknown status/)
      for (const area of [page.locator('.rd-body'), verification])
        assert.ok(await area.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
      await rows.first().press('Enter')
      await verification.getByText(/literal output/).waitFor({ state: 'detached' })
      assert.doesNotMatch(await verification.textContent(), /literal output/)
      await rows.last().press('Enter')
      await verification.getByText('Partial output', { exact: true }).waitFor()
      assert.match(await verification.textContent(), /unknown status/)
      await verification.getByRole('button', { name: 'Hide commands' }).press('Enter')
      await view.waitFor()
      assert.doesNotMatch(await verification.textContent(), /calendar.test|literal output|unknown status|npm/)
      await accept.press('Enter')
      assert.deepEqual(await calls(), [
        { type: 'resolve', data: { id: 'review', answer: 'Accept result', reviewChanges: undefined } },
      ])
    },
  )

  await t.test('a retry can return an older attempt with no recorded commands', async () => {
    await page.setViewportSize({ width: 1280, height: 780 })
    await show(review('old'))
    await open()
    await respond(null)
    await open(scope, retry)
    await respond({ ...scope, commands: [], more: false })
    await verification.getByText(/No commands recorded/).waitFor()
    assert.equal(await rows.count(), 0)
    assert.ok(await accept.isEnabled())
  })

  await t.test('a mismatched response or individual command never discloses another run', async () => {
    for (const field of Object.keys(scope)) {
      const other = { ...scope, [field]: 'unrelated' }
      for (const mismatch of ['response', 'command']) {
        await show(review(field + '-' + mismatch))
        await open()
        const row = log(90, 0, 'npm run unrelated', 'private output', mismatch === 'command' ? other : scope)
        await respond({ ...(mismatch === 'response' ? other : scope), commands: [row], more: false })
        await retry.waitFor()
        assert.ok(await verification.getByRole('alert').isVisible())
        assert.equal(await rows.count(), 0, field + ' mismatch on ' + mismatch)
        assert.doesNotMatch(await verification.textContent(), /unrelated|private output/)
        assert.ok(await accept.isEnabled())
      }
    }
  })

  await t.test('a replacement attempt cannot inherit a late response in the same review panel', async () => {
    await show(review('live'))
    await open()
    const next = { ...scope, attempt: 'run-3', turn: 'turn-3' }
    await show(review('live', { latest: { ...attempt, id: next.attempt, turn: next.turn } }))
    await open(next)
    await respond(
      { ...next, commands: [log(95, 0, 'npm run current', 'latest output', next)], more: false },
      1,
    )
    await rows.first().waitFor()
    await rows.first().press('Enter')
    await verification.getByText(/latest output/).waitFor()
    await respond({ ...scope, commands: [log(90, 1, 'npm run stale', 'earlier output')], more: false })
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    )
    assert.equal(await rows.count(), 1)
    assert.match(await verification.textContent(), /latest output/)
    assert.doesNotMatch(await verification.textContent(), /Exit 1|stale|earlier output/)
    await show(review('live'))
    await view.waitFor()
    assert.equal(await rows.count(), 0)
    assert.doesNotMatch(await verification.textContent(), /latest output/)
    assert.deepEqual(await calls(), [])
  })

  await t.test('task history and the receipt open the original turn after a revision', async () => {
    const first = { ...scope, attempt: earlier.id, turn: earlier.turn }
    const project = review('accepted', {
      task: { status: 'completed' },
      issue: { closed: 'Accept result', acceptance: { at: 150, attempt: earlier.id, decisions: [] } },
    })
    await page.setViewportSize({ width: 355, height: 734 })
    for (const panel of [
      { kind: 'issue', id: 'review' },
      { kind: 'task', id: scope.task },
    ]) {
      await page.evaluate((data) => window.show(data), [project, panel])
      const history = page.locator('.rd-evidence')
      await history.getByText(/Run history/).click()
      const buttons = history.getByRole('button', { name: 'View commands', exact: true })
      assert.equal(await buttons.count(), panel.kind === 'task' ? 2 : 1)
      assert.deepEqual(await calls(), [])
      await open(first, buttons.last())
      await respond({
        ...first,
        commands: [log(25, 1, 'node --test', 'failed prior assertion', first)],
        more: false,
      })
      const command = history.locator('summary').filter({ hasText: 'Exit 1' })
      await command.click()
      await history.getByText('failed prior assertion').waitFor()
      assert.ok(await history.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    }
  })
  assert.deepEqual(errors, [])
})
