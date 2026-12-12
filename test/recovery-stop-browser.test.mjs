import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const owner = { id: 'owner', codex: 'thread', name: 'Hazel', skin: 2, role: 'Lead', chat: [] }
const cwd = '/fixture'

function review(kind) {
  const binding = { attempt: kind + '-attempt', turn: kind + '-turn' }
  const attempt = {
    id: binding.attempt,
    turn: binding.turn,
    worker: owner.id,
    cwd,
    shared: true,
    startedAt: 10,
    endedAt: 20,
    status: 'interrupted',
  }
  const record = { id: kind + '-item', at: 5, attempts: [attempt] }
  const scope = { [kind]: record.id }
  const issue = {
    ...scope,
    id: kind + '-review',
    worker: owner.id,
    kind: 'interrupted',
    title: 'Review the previous turn',
    reason: 'Verify the original turn before releasing queued work.',
    at: 20,
    stop: { ...binding, kind: 'interrupt', questions: [], thread: owner.codex, active: true },
  }
  const task = { ...record, worker: owner.id, title: 'Fix header', status: 'interrupted', deps: [] }
  const delivery = { to: owner.id, kind: 'message', state: 'received', text: 'Check header' }
  const project = {
    id: 'garden',
    name: 'Garden',
    branch: 'main',
    cwd,
    events: [],
    notes: [],
    workers: [owner],
    issues: [issue],
    tasks: kind === 'task' ? [task] : [],
    messages: kind === 'message' ? [{ ...record, ...delivery, attempt: attempt.id }] : [],
  }
  return { project, issue, binding, scope }
}

async function recoveryPage(t) {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const calls = []
  let report
  // The Details helper returns the event collector's result to the real recovery panel.
  await page.exposeFunction('collect', (event) => {
    calls.push(event)
    if (report instanceof Error) throw report
    return report
  })
  await page.evaluate(() => {
    window.events = { push: window.collect }
  })
  const recovery = page.locator('.rd-recovery')
  function panel(kind) {
    const { project, issue, binding, scope } = review(kind)
    const read = { type: 'readRecovery', data: { worker: owner.id, attempt: binding.attempt, ...scope } }
    const show = (panel = { kind: 'issue', id: issue.id }) =>
      page.evaluate((data) => window.show(data), [project, panel])
    const direct = { kind, id: scope[kind] }
    async function check(name, state, threadActive, summary, during) {
      const pending = during && Promise.withResolvers()
      const result = { ...binding, state, threadActive, summary, files: [], checkedAt: Date.now() }
      report = state === 'error' ? new Error(summary) : (pending?.promise ?? result)
      await recovery.getByRole('button', { name, exact: true }).press('Enter')
      if (pending) {
        try {
          await recovery.getByText('Checking…', { exact: true }).waitFor()
          await during()
        } finally {
          pending.resolve(result)
        }
      }
      if (state === 'error') await recovery.getByRole('alert').waitFor()
      else await recovery.getByText(summary, { exact: true }).waitFor()
      assert.deepEqual(calls.splice(0), [read])
    }
    return { project, issue, show, direct, check }
  }
  return { page, errors, calls, recovery, panel }
}

test('stop reviews distinguish saved activity from current task and delivery evidence', async (t) => {
  const fixture = await recoveryPage(t)
  if (!fixture) return
  const { page, errors, calls, recovery, panel } = fixture
  const warning = /previously reported this thread as active/i
  const controls = ['Resume', 'Dismiss'].map((name) => page.getByRole('button', { name, exact: true }))

  for (const kind of ['task', 'message']) {
    const { issue, show, direct, check } = panel(kind)
    await show(direct)
    assert.match(await recovery.innerText(), warning)

    await show()
    assert.match(await recovery.innerText(), warning)
    assert.match(await recovery.innerText(), /Resume and Dismiss/i)
    assert.ok(await page.getByText(issue.reason).isHidden())
    assert.ok(await recovery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.deepEqual(calls, [])

    // Another tab's first positive observation invalidates a previous terminal report.
    issue.stop.active = false
    await show()
    assert.doesNotMatch(await recovery.innerText(), warning)
    await check('Check turn', 'completed', false, 'Earlier result')
    issue.stop.active = true
    await show()
    assert.match(await recovery.innerText(), warning)
    assert.doesNotMatch(await recovery.innerText(), /Earlier result/)
    for (const button of controls) assert.ok(await button.isDisabled())
    await check('Check turn', 'unknown', false, 'History unavailable.')
    assert.match(await recovery.innerText(), warning)
    for (const button of controls) assert.ok(await button.isDisabled())
    await check('Check again', 'unknown', true, 'Thread active but turn history unavailable.')
    for (const button of controls) assert.ok(await button.isDisabled())

    // The persisted stop.active bit stays true. Only this exact turn's evidence changes.
    await check('Check again', 'interrupted', false, 'Codex recorded an interruption.')
    assert.doesNotMatch(await recovery.innerText(), warning)
    await page.setViewportSize({ width: 1200, height: 850 })
    for (const button of controls) {
      assert.ok(await button.isVisible())
      assert.ok(await button.isEnabled())
      assert.ok((await button.boundingBox()).width > 100, 'the warning must leave room for both actions')
    }
    await page.setViewportSize({ width: 375, height: 812 })
    issue.stop.turn = 'different-turn'
    await show()
    await page.getByText(/Inspect the original thread/).waitFor()
    assert.equal(await recovery.count(), 0)
    // The same worker may have other records. Never show the old stop on them.
    issue[kind] = 'unrelated'
    await show(direct)
    assert.doesNotMatch(await recovery.innerText(), warning)
  }
  assert.deepEqual(errors, [])
})

test('direct task checks hold only stop reviews and invalidate earlier confirmations', async (t) => {
  const fixture = await recoveryPage(t)
  if (!fixture) return
  const { page, errors, panel } = fixture
  const button = (name) => page.getByRole('button', { name, exact: true })
  async function controls(disabled) {
    for (const name of ['Resume', 'Reassign', 'Cancel task', 'Edit'])
      assert.equal(await button(name).isDisabled(), disabled, name)
  }

  for (const action of ['ordinary', 'Reassign', 'Cancel task']) {
    const { project, issue, show, direct, check } = panel('task')
    project.id = action
    project.workers.push({ ...owner, id: 'peer', codex: 'other', name: 'Bo' })
    const stop = action !== 'ordinary'
    if (stop) delete issue.stop.active
    else delete issue.stop
    await show(direct)
    await controls(false)
    const confirm = button(action === 'Reassign' ? 'Reassign task' : 'Confirm cancellation')
    if (stop) {
      await button(action).click()
      if (action === 'Reassign') await page.getByLabel('Reassign to').selectOption('peer')
      assert.ok(await confirm.isEnabled())
    }
    await check('Check turn', 'active', true, 'Original turn is active.', () => controls(stop))
    await controls(stop)
    assert.equal(await confirm.count(), 0)
    // No fresh snapshot has arrived yet. Neither a broken read nor an unknown
    // outcome can erase the activity we just saw in this panel.
    await check('Check again', 'error', false, 'Connection lost.')
    await controls(stop)
    await check('Check again', 'unknown', false, 'History unavailable.')
    await controls(stop)
    await check('Check again', 'interrupted', false, 'Original turn ended.')
    await controls(false)
    assert.equal(await confirm.count(), 0)
    if (stop) await page.getByText(/Resume can start queued work/).waitFor()
    if (action === 'Reassign') {
      await button(action).click()
      assert.equal(await page.getByLabel('Reassign to').inputValue(), owner.id)
      assert.ok(await confirm.isDisabled())
    }
  }
  assert.deepEqual(errors, [])
})

test('an open owner edit keeps its draft through a stop reported in another tab', async (t) => {
  const fixture = await recoveryPage(t)
  if (!fixture) return
  const { page, errors, panel } = fixture
  const { project, issue, show, direct, check } = panel('task')
  const button = (name) => page.getByRole('button', { name, exact: true })
  project.workers.push({ ...owner, id: 'peer', codex: 'other', name: 'Bo' })
  delete issue.stop.active
  await show(direct)
  await button('Edit').click()
  await page.locator('[name=title]').fill('Revised goal')
  await page.getByLabel('Assign to').selectOption('peer')
  issue.stop.active = true
  await show(direct)
  assert.ok(await button('Save changes').isHidden())
  assert.ok(await button('Continue editing').isDisabled())
  await check('Check turn', 'unknown', false, 'History unavailable.')
  assert.ok(await button('Continue editing').isDisabled())
  await check('Check again', 'completed', false, 'Turn ended.')
  await button('Continue editing').click()
  assert.ok(await button('Save changes').isEnabled())
  assert.equal(await page.locator('[name=title]').inputValue(), 'Revised goal')
  assert.equal(await page.getByLabel('Assign to').inputValue(), 'peer')
  assert.deepEqual(errors, [])
})
