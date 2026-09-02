import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const owner = { id: 'docs', name: 'Docs', skin: 1, chat: [], role: 'Engineer' }
const start = { branch: 'main', revision: 'a'.repeat(40), dirty: false }
const stream = { bytes: 10, digest: '1'.repeat(64) }
const check = {
  ...start,
  id: 'run',
  worker: owner.id,
  name: 'unit tests',
  source: 'package.json',
  cwd: '/fixture',
  startedAt: 10,
  endedAt: 20,
  status: 'passed',
  code: 0,
  stdout: stream,
  stderr: stream,
  generation: 'generation',
  fingerprint: 'fingerprint',
  identity: 'checkout',
}
const attempt = {
  id: 'latest',
  worker: owner.id,
  turn: 'turn',
  checkRunId: check.id,
  startedAt: 40,
  endedAt: 90,
  status: 'completed',
  cwd: check.cwd,
  before: start,
  after: { ...start, revision: 'b'.repeat(40), dirty: true },
  shared: true,
}
const task = {
  id: 'api',
  title: 'Repair totals',
  worker: owner.id,
  expected: 'Total includes discounts.',
  result: 'All tests passed.',
  at: 1,
  status: 'blocked',
  review: true,
  deps: [],
  assignmentVersion: 'v2',
  requireCheck: true,
  checkGeneration: 'generation',
  attempts: [attempt],
  checkRuns: [check],
}
const issue = {
  id: 'review',
  title: 'Review totals',
  kind: 'review',
  task: task.id,
  worker: owner.id,
  at: 100,
  reason: 'Check the changed decision. ' + task.expected,
  result: task.result,
}
const project = {
  id: 'shop',
  name: 'Shop',
  branch: 'main',
  cwd: check.cwd,
  workers: [owner],
  messages: [],
  notes: [],
  events: [],
  issues: [issue],
  tasks: [task],
}

test('result approval separates the report from the recorded starting check', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const show = (update = {}, extra = {}) =>
    page.evaluate(
      (data) => window.show(data),
      [
        { ...project, tasks: [{ ...task, ...update }], ...extra },
        { kind: 'issue', id: issue.id },
      ],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const verification = page.getByRole('region', { name: 'Verification' })
  const comparison = page.getByRole('region', { name: 'Result comparison' })
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 710 })
    await page.evaluate((n) => (document.documentElement.dataset.theme = n === 320 ? 'dark' : 'light'), width)
    await show()
    assert.match(
      await comparison.innerText(),
      /Expected outcome.*Total includes discounts.*Worker report.*All tests passed/s,
    )
    assert.equal(await page.getByText(task.expected, { exact: true }).count(), 1)
    assert.equal(await page.getByText('Check the changed decision.', { exact: true }).count(), 1)
    assert.match(
      await verification.innerText(),
      /Final revision bbbbbbbb.*Uncommitted changes.*Passed before work began.*aaaaaaaa/s,
    )
    assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await button('Inspect unit tests').press('Enter')
    assert.deepEqual(await events(), [{ kind: 'task', id: task.id, tab: 'checks', source: check.id }])
  }
  const failed = { ...check, id: 'failure', name: 'integration', status: 'failed', code: 1 }
  await show({ attempts: [{ ...attempt, after: { dirty: true } }] })
  assert.match(await verification.innerText(), /Final revision unavailable.*Uncommitted changes/)
  await show({ checkRuns: [{ ...failed, id: check.id }] })
  assert.match(await verification.innerText(), /Linked check · Failed/)
  await show({ checkRuns: [check, failed] })
  assert.match(await verification.innerText(), /Separate task check · Failed/)
  await button('Inspect integration').press('Enter')
  assert.deepEqual(await events(), [{ kind: 'task', id: task.id, tab: 'checks', source: failed.id }])
  for (const update of [
    { checkRuns: [check, check] },
    { checkRuns: [{ ...check, cwd: '/other' }] },
    { checkRuns: [{ ...check, worker: 'elsewhere' }] },
    { checkRuns: [{ ...check, revision: 'b'.repeat(40) }] },
    { checkRuns: [{ ...check, code: 1 }] },
    { attempts: [attempt, { ...attempt, id: 'new', checkRunId: undefined }] },
    { attempts: [{ ...attempt, endedAt: 101 }] },
    { result: 'Another result' },
  ]) {
    await show(update)
    assert.doesNotMatch(await verification.innerText(), /Passed before work began/)
  }
  await show({ attempts: [], checkRuns: [], requireCheck: false })
  assert.match(await verification.innerText(), /could not be matched/)
  assert.equal(await verification.getByRole('button').count(), 0)
  await button('Accept result').press('Enter')
  assert.deepEqual(await events(), [
    { type: 'resolve', data: { id: issue.id, answer: 'Accept result', reviewChanges: undefined } },
  ])
  assert.deepEqual(errors, [])
})
