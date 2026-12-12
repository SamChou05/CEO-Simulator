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

test('stop reviews distinguish saved activity from current task and delivery evidence', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  const calls = []
  let report
  // The Details helper returns the event collector's result to the real recovery panel.
  await page.exposeFunction('collect', (event) => {
    calls.push(event)
    return report
  })
  await page.evaluate(() => {
    window.events = { push: window.collect }
  })
  const recovery = page.locator('.rd-recovery')
  const warning = /previously reported this thread as active/i
  const controls = ['Resume', 'Dismiss'].map((name) => page.getByRole('button', { name, exact: true }))

  for (const kind of ['task', 'message']) {
    const { project, issue, binding, scope } = review(kind)
    const read = { type: 'readRecovery', data: { worker: owner.id, attempt: binding.attempt, ...scope } }
    const show = (panel = { kind: 'issue', id: issue.id }) =>
      page.evaluate((data) => window.show(data), [project, panel])
    const direct = { kind, id: scope[kind] }
    await show(direct)
    assert.match(await recovery.innerText(), warning)
    if (kind === 'task') await page.getByText(/Resume can start queued work/).waitFor()

    await show()
    assert.match(await recovery.innerText(), warning)
    assert.match(await recovery.innerText(), /Resume and Dismiss/i)
    assert.ok(await page.getByText(issue.reason).isHidden())
    assert.ok(await recovery.evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    assert.deepEqual(calls, [])

    async function check(name, state, threadActive, summary) {
      report = { ...binding, state, threadActive, summary, files: [], checkedAt: Date.now() }
      await recovery.getByRole('button', { name, exact: true }).press('Enter')
      await recovery.getByText(summary, { exact: true }).waitFor()
      assert.deepEqual(calls.splice(0), [read])
    }
    // Another tab's first positive observation invalidates a previous terminal report.
    issue.stop.active = false
    await show()
    assert.doesNotMatch(await recovery.innerText(), warning)
    await check('Check turn', 'completed', false, 'Earlier result')
    issue.stop.active = true
    await show()
    assert.match(await recovery.innerText(), warning)
    assert.doesNotMatch(await recovery.innerText(), /Earlier result/)
    await check('Check turn', 'unknown', false, 'History unavailable.')
    assert.match(await recovery.innerText(), warning)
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
