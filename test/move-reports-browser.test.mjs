import assert from 'node:assert/strict'
import test from 'node:test'
import { turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { detailsPage } from './helpers/details-page.mjs'

function fixture() {
  const source = {
    id: 'source',
    name: 'Ada',
    role: 'Writer',
    skin: 1,
    chat: [],
    missionVersion: 'a'.repeat(64),
  }
  const target = { ...source, id: 'target', name: 'Ben', missionVersion: 'b'.repeat(64) }
  const author = {
    ...source,
    id: 'author',
    name: 'Ben',
    cwd: '/other',
    branch: 'api',
    chat: [{ role: 'assistant', text: 'private chat', at: 2 }],
  }
  const task = {
    id: 'docs',
    title: 'Publish docs',
    at: 1,
    worker: source.id,
    status: 'failed',
    assignmentVersion: 'v1',
    deps: ['api', 'child'],
    codeDeps: ['api'],
  }
  const prior = {
    id: 'api',
    title: 'Build API',
    at: 2,
    worker: author.id,
    status: 'completed',
    deps: [],
    attempts: [
      {
        id: 'run-id',
        worker: author.id,
        status: 'completed',
        startedAt: 2,
        endedAt: 3,
        reason: 'private reason',
      },
    ],
    result: 'private omitted prefix' + '🧪' + 'x'.repeat(3450) + '\nAPI ready <b>plain text</b>',
  }
  const child = {
    id: 'child',
    title: 'Review API',
    at: 3,
    worker: author.id,
    status: 'cancelled',
    deps: [],
    parent: task.id,
    result: 'private rejected report',
  }
  const unrelated = {
    ...prior,
    id: 'other',
    title: 'Other change',
    attempts: [],
    result: 'private unrelated report',
  }
  const p = {
    id: 'p',
    name: 'Docs',
    cwd: '/docs',
    branch: 'main',
    workers: [source, target, author],
    tasks: [task, child, prior, unrelated],
    events: [],
    messages: [],
    issues: [],
    notes: [{ id: 'note', at: 2, text: 'private note' }],
  }
  return { p, task, prior, child, target, author }
}

test('Reassign previews only automatic prerequisite excerpts, with the exact source and no extra input', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.setViewportSize({ width: 320, height: 568 })
  await page.locator('.shade').evaluate((el) => (el.className = 'shade panel-task'))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const events = () => page.evaluate(() => window.events.splice(0))
  const show = (p) =>
    page.evaluate(
      (args) => window.show(args),
      [p, { kind: 'task', id: 'docs' }, { online: true, signedIn: true, projects: [p] }],
    )
  const toggle = page.getByText(/^Preview prerequisite results/)
  const body = page.getByRole('region', { name: 'Prerequisite results' })
  const excerpts = body.locator('.rd-move-excerpt')
  const { p, task, prior, child, target, author } = fixture()
  await show(p)
  await button('Reassign').click()
  await page.getByRole('combobox', { name: 'Reassign to' }).selectOption(target.id)
  assert.equal(await body.count(), 0)
  await toggle.press('Enter')
  await body.waitFor()
  const entries = turnEntries(
    p,
    { ...target, run: { key: 'submitted' } },
    { ...task, worker: target.id },
    [],
    'Assignment',
  )
  const reports = JSON.parse(groupText(entries, 'relayResults'))
  assert.deepEqual(
    await excerpts.allTextContents(),
    reports.map((row) => row.text),
  )
  const text = await body.innerText()
  assert.match(text, /R1 · Accepted result · Showing end only/)
  assert.match(text, /Ben \(author\).*completed/)
  assert.match(text, /Assigned checkout · \/other · api/)
  assert.match(text, /Last attempt · run-id/)
  assert.match(text, /R2 · Title only/)
  assert.doesNotMatch(text, /private/)
  assert.equal(await body.locator('input,textarea,b').count(), 0)
  assert.ok(
    await body.evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight > el.clientHeight),
  )
  await body.getByRole('button', { name: /Build API/ }).press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: prior.id }])

  for (const change of [
    { activityStale: true },
    { storageHold: true },
    { tasks: [...p.tasks, prior] },
    { workers: [...p.workers, author] },
    { tasks: [task, child] },
  ]) {
    await show({ ...p, ...change })
    assert.match(await body.innerText(), /unverified|unavailable/)
    assert.equal(await body.locator('button,.rd-move-excerpt').count(), 0)
  }
  // An older imported result can contain the exact command sent to a different
  // worker. Preview and dispatch strip it before applying the excerpt limit.
  author.imported = true
  const legacy =
    'API verified\r\nRELAY_run-id ' +
    JSON.stringify({ tool: 'relay_send', arguments: { to: 'Ada', text: 'PRIVATE'.repeat(600) } })
  prior.result = legacy
  await show(p)
  const cleaned = turnEntries(
    p,
    { ...target, run: { key: 'next' } },
    { ...task, worker: target.id },
    [],
    'Assignment',
  )
  const cleanReports = JSON.parse(groupText(cleaned, 'relayResults'))
  assert.deepEqual(cleanReports[0], { id: 'R1', source: 'result', text: 'API verified', truncated: false })
  assert.deepEqual(
    await excerpts.allTextContents(),
    cleanReports.map((r) => r.text),
  )
  assert.equal(prior.result, legacy)
  author.imported = false
  prior.status = 'blocked'
  prior.result = 'private pending review'
  await show(p)
  assert.match(await body.innerText(), /No accepted result/)
  assert.deepEqual(await excerpts.allTextContents(), [child.title])
  prior.status = 'completed'
  prior.result = 'New accepted result'
  prior.attempts[0].worker = 'another'
  await show(p)
  assert.doesNotMatch(await body.innerText(), /run-id|private/)
  assert.deepEqual(await excerpts.allTextContents(), [prior.result, child.title])
  await button('Reassign task').click()
  assert.deepEqual(await events(), [
    {
      type: 'reassign',
      data: {
        id: task.id,
        worker: target.id,
        expectedOwner: target.missionVersion,
        expectedWorker: task.worker,
        expectedAssignmentVersion: task.assignmentVersion,
        expectedStatus: task.status,
        expectedTurnId: null,
      },
    },
  ])
  assert.deepEqual(errors, [])
})

test('Edit previews the draft prerequisite order and applies the shared byte budget before showing any text', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, task, prior, target } = fixture()
  task.status = 'interrupted'
  target.cwd = '/another'
  target.branch = 'next'
  const reports = Array.from({ length: 12 }, (_, i) => ({
    ...prior,
    id: 'dep-' + i,
    title: 'Dependency ' + i,
    attempts: [],
    result: '<'.repeat(3400) + '🧪 Report ' + i,
  }))
  p.tasks = [task, ...reports]
  task.deps = reports.map((row) => row.id).reverse()
  task.codeDeps = []
  await page.evaluate(
    (args) => window.show(args),
    [p, { kind: 'task', id: task.id }, { online: true, signedIn: true, projects: [p] }],
  )
  await page.getByRole('button', { name: 'Edit', exact: true }).click()
  await page.getByRole('combobox', { name: /^Assign to/ }).selectOption(target.id)
  await page.getByText(/^Preview prerequisite results/).press('Space')
  const region = page.getByRole('region', { name: 'Prerequisite results' })
  await region.waitFor()
  const excerpts = region.locator('.rd-move-excerpt')
  const entries = turnEntries(
    p,
    { ...target, run: { key: 'next' } },
    { ...task, worker: target.id },
    [],
    'Assignment',
  )
  const payload = JSON.parse(groupText(entries, 'relayResults'))
  assert.ok(payload.every((row) => row.truncated))
  assert.deepEqual(
    await excerpts.allTextContents(),
    payload.map((row) => row.text),
  )
  const deps = page.locator('input[name=deps]')
  for (let i = 0; i < 3; i++) await deps.nth(i).uncheck()
  // Nine reports fit without trimming. Restore the previously omitted prefixes.
  assert.deepEqual(
    await excerpts.allTextContents(),
    reports
      .slice(3)
      .reverse()
      .map((r) => r.result),
  )
  assert.deepEqual(await page.evaluate(() => window.events), [])
  assert.deepEqual(errors, [])
})
