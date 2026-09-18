import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const revision = 'a'.repeat(40)
const stream = { bytes: 0, digest: 'd'.repeat(64) }
const check = {
  id: 'passed',
  name: 'payment',
  source: 'relay.json',
  worker: 'qa',
  cwd: '/qa',
  branch: 'qa',
  revision,
  startedAt: 30,
  endedAt: 35,
  status: 'passed',
  code: 0,
  stdout: stream,
  stderr: stream,
}
const run = (id, worker, start) => ({
  id,
  worker,
  turn: 'turn-' + id,
  status: 'completed',
  cwd: '/' + worker,
  startedAt: start,
  endedAt: start + 5,
  after: { branch: worker, revision, dirty: false },
})
const interrupted = {
  ...run('original', 'eng', 10),
  status: 'interrupted',
  reason: 'PRIVATE',
  unconfirmed: [{ kind: 'file', at: 12, event: 'write' }],
}
const repair = run('fixed', 'backup', 20)
const verified = {
  ...run('verified', 'qa', 40),
  before: { revision, branch: 'qa', dirty: false },
  checkRunId: check.id,
}
const reports = [
  { task: 'repair', worker: 'backup', attempt: repair.id },
  { task: 'verify', worker: 'qa', attempt: verified.id },
]
const accepted = { ...run('accepted', 'lead', 50), delegatedReports: reports }
const issue = {
  id: 'receipt',
  kind: 'review',
  task: 'parent',
  worker: 'lead',
  at: 60,
  turn: accepted.turn,
  title: 'Review payment',
  closed: 'Accept result',
  result: 'Ready for review.',
  acceptance: { at: 61, attempt: accepted.id, revision, decisions: [] },
}
const task = (id, title, worker, attempts) => ({
  id,
  title,
  worker,
  status: 'completed',
  at: 1,
  attempts,
  deps: [],
  parent: id === 'parent' ? undefined : 'parent',
})
const parent = task('parent', 'Fix payment', 'lead', [
  accepted,
  { ...run('new-parent', 'lead', 90), delegatedReports: [] },
])
const fix = task('repair', 'Repair checkout totals', 'backup', [interrupted, repair])
// Even the current owner and latest successful check have changed.
const qa = {
  ...task('verify', 'Verify payment totals', 'other', [verified, run('later-qa', 'other', 80)]),
  result: 'NEW REPORT',
  checkRuns: [check, { ...check, id: 'later', name: 'new-check', revision: 'b'.repeat(40) }],
}
const project = {
  id: 'payments',
  name: 'Payments',
  cwd: '/fixture',
  branch: 'main',
  workers: ['lead', 'eng', 'backup', 'qa', 'other'].map((id, skin) => ({
    id,
    skin,
    name: ['Lead', 'Engineer', 'Backup', 'QA', 'QA'][skin],
    role: 'Developer',
    archived: id === 'eng',
    chat: [],
  })),
  tasks: [parent, fix, qa, task('excluded', 'OMITTED', 'qa', [run('unused', 'qa', 25)])],
  events: [],
  messages: [],
  notes: [],
  issues: [issue],
}
test('accepted receipt links only delegated reports supplied to the exact parent attempt', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const review = { kind: 'issue', id: issue.id }
  const show = (changes = {}, panel = review) =>
    page.evaluate(
      (data) => window.show(data),
      [
        { ...project, ...changes },
        panel,
        {
          projects: [
            { ...project, ...changes },
            { ...project, id: 'other-project' },
          ],
        },
      ],
    )
  const events = () => page.evaluate(() => window.events.splice(0))
  const region = page.getByRole('region', { name: 'Delegated evidence' })
  const button = (name) => region.getByRole('button', { name, exact: true })
  await show()
  const text = await region.innerText()
  for (const part of [
    'fixed',
    'verified',
    'Earlier attempt interrupted',
    'File change completion unconfirmed',
    revision,
    'payment',
  ])
    assert.ok(text.includes(part), text)
  assert.doesNotMatch(text, /PRIVATE|OMITTED|new-parent|later-qa|new-check|NEW REPORT|b{40}/)
  assert.equal(await region.getByRole('article').count(), 2)
  assert.deepEqual(await events(), [])
  await button('Repair checkout totals').click()
  await button('Backup').click()
  await button('Engineer · Archived').click()
  await button('QA · qa').click()
  await button('Passed before work · payment').press('Enter')
  const target = { kind: 'task', id: 'verify', tab: 'checks', source: check.id }
  assert.deepEqual(await events(), [
    { kind: 'task', id: 'repair' },
    { kind: 'thread', id: 'backup' },
    { kind: 'thread', id: 'eng' },
    { kind: 'thread', id: 'qa' },
    target,
  ])
  await show({}, target)
  const focused = page.locator('[data-check-run]:focus')
  assert.equal(await focused.getAttribute('data-check-run'), check.id)
  assert.ok((await focused.locator('..').innerText()).includes(revision))

  for (const width of [320, 390, 1100]) {
    await page.setViewportSize({ width, height: 800 })
    await show({
      tasks: [
        parent,
        fix,
        { ...qa, title: 'Scope'.repeat(24), checkRuns: [{ ...check, name: 'a'.repeat(80) }] },
      ],
    })
    assert.ok(
      await region.evaluate((el) =>
        [el, el.closest('.modal'), ...el.querySelectorAll('article,button')].every(
          (box) =>
            box.clientWidth > 0 &&
            box.scrollWidth <= box.clientWidth + 1 &&
            box.getBoundingClientRect().right <= innerWidth + 1,
        ),
      ),
    )
  }

  const linked = (delegatedReports) => ({ ...parent, attempts: [{ ...accepted, delegatedReports }] })
  for (const refs of [undefined, []]) {
    await show({ tasks: [linked(refs), fix, qa] })
    assert.equal(await region.count(), 0)
  }
  await show({ tasks: [{ ...parent, attempts: [accepted, accepted] }, fix, qa] })
  assert.equal(await region.count(), 0)
  await show({ issues: [{ ...issue, closed: undefined, acceptance: undefined }] })
  assert.equal(await region.count(), 0)
  for (const changed of [
    { id: 'other-project' },
    { issues: [issue, issue] },
    { issues: [{ ...issue, turn: 'different' }] },
    { tasks: [linked('malformed'), qa] },
    { messages: [{ id: 'collision', attempts: [accepted] }] },
  ]) {
    await show(changed)
    assert.equal(await region.count(), 0)
    await page.getByText('Delegated evidence unavailable or ambiguous.').waitFor()
  }
  await show({ tasks: [parent, qa] })
  assert.match(await region.innerText(), /Report 1 unavailable/)
  assert.equal(await button('Passed before work · payment').count(), 1)
  assert.equal(await button('Backup').count(), 0)
  const qaOnly = linked([reports[1]])
  for (const changes of [
    { tasks: [qaOnly] },
    { tasks: [qaOnly, qa, qa] },
    { tasks: [qaOnly, { ...qa, parent: 'other' }] },
    { tasks: [qaOnly, { ...qa, attempts: [qa.attempts[1]] }] },
    { tasks: [qaOnly, { ...qa, attempts: [verified, verified] }] },
    { tasks: [qaOnly, { ...qa, attempts: [{ ...verified, status: 'interrupted' }] }] },
    { tasks: [qaOnly, { ...qa, attempts: [{ ...verified, worker: 'other' }] }] },
    { tasks: [qaOnly, { ...qa, attempts: [{ ...verified, endedAt: 80 }] }] },
    { tasks: [qaOnly, qa], messages: [{ id: 'duplicate', attempts: [verified] }] },
    { tasks: [qaOnly, qa], workers: project.workers.filter((w) => w.id !== 'qa') },
    { tasks: [qaOnly, qa], workers: [...project.workers, project.workers[3]] },
    { tasks: [linked([reports[1], reports[1]]), qa] },
    { tasks: [linked([null]), qa] },
  ]) {
    await show(changes)
    assert.match(await region.innerText(), /unavailable or ambiguous/)
    assert.equal(await region.getByRole('button').count(), 0)
    assert.doesNotMatch(await region.innerText(), /Verify payment|new-check/)
  }
  for (const checkRuns of [
    [],
    [check, check],
    [{ ...check, worker: 'other' }],
    [{ ...check, cwd: '/other' }],
    [{ ...check, revision: 'b'.repeat(40) }],
    [qa.checkRuns[1]],
  ]) {
    await show({ tasks: [qaOnly, { ...qa, checkRuns }] })
    assert.match(await region.innerText(), /Check record unavailable/)
    assert.equal(await region.getByRole('button', { name: /Passed/ }).count(), 0)
  }
  for (const unconfirmed of [
    undefined,
    [{ kind: 'file', approval: 'permission', at: 13 }],
    [{ kind: 'command', event: 'cmd', at: 11 }],
  ]) {
    await show({ tasks: [parent, { ...fix, attempts: [{ ...interrupted, unconfirmed }, repair] }, qa] })
    assert.match(await region.innerText(), /Earlier attempt interrupted/)
    assert.doesNotMatch(await region.innerText(), /File change/)
  }
  await show({
    tasks: [parent, { ...fix, attempts: [repair, { ...interrupted, startedAt: 90, endedAt: 99 }] }, qa],
  })
  assert.doesNotMatch(await region.innerText(), /interrupted|Engineer/)
  assert.deepEqual(await events(), [])
  assert.deepEqual(errors, [])
})
