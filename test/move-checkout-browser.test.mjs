import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const from = { id: 'ada', name: 'Ada', role: 'Dev', chat: [], skin: 0, missionVersion: 'a'.repeat(64) }
const to = {
  ...from,
  id: 'rio',
  name: 'Rio',
  cwd: '/worktrees/docs',
  branch: 'docs',
  missionVersion: 'b'.repeat(64),
  lead: true,
}
const other = { ...to, id: 'ben', name: 'Ben', cwd: '/worktrees/other', missionVersion: 'c'.repeat(64) }
const recorded = { branch: 'original', revision: '1'.repeat(40), dirty: true }
const source = { branch: 'source-now', revision: '2'.repeat(40), dirty: false }
const target = { branch: 'target-now', revision: '3'.repeat(40), dirty: true }
const last = {
  id: 'attempt',
  worker: from.id,
  status: 'interrupted',
  cwd: '/repo',
  shared: true,
  startedAt: 2,
  endedAt: 3,
  after: recorded,
}
const task = {
  id: 'docs',
  title: 'Update docs',
  at: 1,
  worker: from.id,
  status: last.status,
  assignmentVersion: 'v1',
  deps: [],
  attempts: [{ ...last, id: 'prior' }, last],
}
const scope = (worker) => ({
  task: task.id,
  attempt: last.id,
  worker: worker.id,
  expectedWorker: from.id,
  expectedOwner: worker.missionVersion,
  expectedAssignmentVersion: task.assignmentVersion,
})
const observation = (worker) => ({
  ...scope(worker),
  observedAt: Date.now(),
  source,
  target,
  recorded,
  recordedInTarget: 'included',
  sourceInTarget: 'missing',
})

test('read-only checkout comparison during reassignment', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.querySelector('.shade').className = 'shade panel-task'
    window.calls = []
    window.pending = []
    window.events.push = (event) => {
      window.calls.push(event)
      if (event.type !== 'readMoveCheckout') return
      const reply = Promise.withResolvers()
      window.pending.push(reply)
      return reply.promise
    }
  })
  const show = (assignment, changes = {}) => {
    const p = {
      id: 'p',
      name: 'Docs',
      cwd: last.cwd,
      branch: 'main',
      workers: [from, to, other],
      tasks: [assignment],
      messages: [],
      issues: [],
      events: [],
      notes: [],
      ...changes,
    }
    return page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: assignment.id }, { online: true, signedIn: true, projects: [p] }],
    )
  }
  const calls = () => page.evaluate(() => window.calls.splice(0))
  const reply = (value, index = 0) =>
    page.evaluate(
      async ([result, i]) => {
        const [read] = window.pending.splice(i, 1)
        if (result) read.resolve(result)
        else read.reject(new Error('Repository unavailable'))
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
      },
      [value, index],
    )
  const button = (name) => page.getByRole('button', { name, exact: true })
  const select = page.getByRole('combobox', { name: 'Reassign to' })
  const review = page.getByRole('region', { name: 'Checkout comparison' })
  const compare = button('Compare checkouts')
  const submit = button('Reassign task')
  async function choose(assignment, changes) {
    await show(assignment, changes)
    if (await select.count()) await button('Keep assignee').click()
    await button('Reassign').click()
    await select.selectOption(to.id)
  }
  async function read(control, worker = to) {
    await control.press('Enter')
    assert.deepEqual(await calls(), [{ type: 'readMoveCheckout', data: scope(worker) }])
    assert.ok(await submit.isEnabled())
  }

  await t.test('ineligible moves never offer a comparison or request Git data', async () => {
    const cases = [
      [{}, { workers: [from, { ...to, cwd: last.cwd }] }],
      [{}, { demo: true }],
      [{ planOnly: true }],
      [{ status: 'queued' }],
      [{ attempts: [] }],
      [{ attempts: [last, last] }],
      [{ attempts: [{ ...last, worker: other.id }] }],
      [{ attempts: [{ ...last, cwd: '/unrelated' }] }],
      [{ attempts: [{ ...last, status: 'completed' }] }],
      [{ attempts: [{ ...last, status: 'failed' }] }],
      [{ id: 'active' }, { workers: [{ ...from, run: { task: 'active', turn: 'turn' } }, to] }],
    ]
    for (const [index, [fields, changes]] of cases.entries()) {
      await choose({ ...task, id: String(index), ...fields }, changes)
      assert.equal(await compare.count(), 0, 'case ' + index)
    }
    assert.deepEqual(await calls(), [])
  })

  await t.test('comparison is explicit, reflects both histories and refreshes on demand', async () => {
    await choose(task)
    await compare.waitFor()
    assert.deepEqual(await calls(), [])
    await read(compare)
    const first = observation(to)
    await reply(first)
    const refresh = review.getByRole('button', { name: /Refresh/i })
    await refresh.waitFor()
    assert.equal(
      await review.locator('time').getAttribute('datetime'),
      new Date(first.observedAt).toISOString(),
    )
    for (const [state, status] of [[recorded, /included/i], [source, /missing/i], [target]]) {
      const row = review.getByText(state.branch, { exact: true }).locator('..')
      assert.equal(await row.locator('code').textContent(), state.revision)
      assert.match(await row.innerText(), state.dirty ? /uncommitted/i : /clean/i)
      if (status) assert.match(await row.innerText(), status)
    }
    assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await read(refresh)
    await reply({
      ...observation(to),
      target: { ...target, branch: 'refreshed' },
      recordedInTarget: 'unknown',
      sourceInTarget: 'unknown',
    })
    assert.match(await review.innerText(), /refreshed/)
    assert.match(await review.innerText(), /unknown/i)
    assert.doesNotMatch(await review.innerText(), /target-now|included|missing/i)
  })

  await t.test('incomplete evidence cannot substitute for the final observation', async () => {
    await choose({
      ...task,
      status: 'failed',
      attempts: [{ ...last, status: 'failed', after: { revision: 'missing' } }],
    })
    await read(compare)
    const sha256 = 'abcdef01'.repeat(8)
    await reply({
      ...observation(to),
      recorded: undefined,
      recordedInTarget: 'unknown',
      source: { ...source, revision: sha256 },
    })
    assert.match(await review.innerText(), /no final checkout observation/i)
    assert.deepEqual(await review.locator('code').allTextContents(), [sha256, target.revision])
    assert.ok(await review.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
  })

  await t.test('unrelated or malformed data stays hidden and a retry remains possible', async () => {
    await choose(task)
    for (const invalid of [
      ...Object.keys(scope(to)).map((field) => ({ [field]: 'unrelated' })),
      { recorded: { ...recorded, dirty: false } },
      { source: { ...source, revision: 'abbrev' } },
      { target: { ...target, revision: '0'.repeat(40) } },
      { target: { ...target, branch: ' ' } },
      { target: { ...target, dirty: 'true' } },
    ]) {
      await read(compare)
      await reply({ ...observation(to), ...invalid })
      await review.getByRole('alert').waitFor()
      assert.doesNotMatch(await review.innerText(), /source-now|target-now|original/)
    }
  })

  await t.test('an old destination cannot publish a late result for a newer one', async () => {
    await choose(task)
    await read(compare)
    await select.selectOption(other.id)
    await read(compare, other)
    await reply({ ...observation(other), target: { ...target, branch: 'latest-owner' } }, 1)
    await reply(observation(to))
    assert.match(await review.innerText(), /latest-owner/)
    assert.doesNotMatch(await review.innerText(), /target-now/)
    await select.selectOption(to.id)
    await read(compare)
    await reply(null)
    assert.doesNotMatch(await review.innerText(), /latest-owner|target-now/)
    await submit.click()
    assert.deepEqual(await calls(), [
      {
        type: 'reassign',
        data: {
          id: task.id,
          worker: to.id,
          expectedWorker: from.id,
          expectedOwner: to.missionVersion,
          expectedStatus: task.status,
          expectedAssignmentVersion: task.assignmentVersion,
          expectedTurnId: null,
        },
      },
    ])
  })
  assert.deepEqual(errors, [])
})
