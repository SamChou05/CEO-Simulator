import assert from 'node:assert/strict'
import test from 'node:test'
import { detailsPage } from './helpers/details-page.mjs'

const child = (id, title, status, fields) => ({
  id,
  title,
  worker: id,
  parent: 'release',
  status,
  deps: [],
  at: 1,
  ...fields,
})
const api = child('api', 'Update endpoints', 'completed', {
  delegatedByLead: true,
  files: 'src/api.ts',
  result: 'Endpoints verified.',
})
const docs = child('docs', 'Draft notes', 'cancelled', { delegatedByLead: false, result: 'Obsolete draft' })
const tests = child('tests', 'Verify builds', 'blocked')
const ops = child('ops', 'Inspect rollout', 'blocked')
const qa = child('qa', 'Audit policy', 'waiting', { requireCheck: true })
const guide = child('guide', 'Publish guide', 'waiting', { deps: [docs.id] })
const issue = (kind, task, title) => ({ id: kind + '-id', kind, task, worker: task, title, at: 2 })

test('lead progress groups exact child links and requests on a narrow screen', async (t) => {
  const fixture = await detailsPage(t)
  if (!fixture) return
  const { page, errors } = fixture
  await page.evaluate(() => (document.querySelector('.shade').className = 'shade panel-task'))
  const workers = ['lead', 'api', 'docs', 'tests', 'ops', 'qa', 'guide'].map((id, skin) => ({
    id,
    name: ['tests', 'ops'].includes(id) ? 'Sam' : id,
    lead: id === 'lead',
    role: 'Developer',
    skin,
    chat: [],
  }))
  const project = {
    id: 'p',
    name: 'Pages',
    cwd: '/fixture',
    branch: 'main',
    workers,
    notes: [],
    messages: [],
    events: [],
  }
  const show = (children, issues = [], changes = {}, parentChanges = {}) => {
    const parent = {
      id: 'release',
      title: 'Release',
      worker: 'lead',
      status: 'waiting',
      at: 1,
      deps: children.map((c) => c.id),
      ...parentChanges,
    }
    return page.evaluate(
      (args) => window.show(args),
      [
        { ...project, tasks: [parent, ...children], issues, ...changes },
        { kind: 'task', id: parent.id },
      ],
    )
  }
  const section = page.locator('details.rd-lead-progress')
  const summary = section.locator('summary')
  const button = (text) => page.locator('button').filter({ hasText: text })
  const events = () => page.evaluate(() => window.events.splice(0))

  await show([api])
  assert.equal(await section.count(), 0)
  assert.ok(await button(api.title).isVisible())
  await page.setViewportSize({ width: 320, height: 700 })
  await page.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
  const children = [api, docs, tests, ops, qa, guide]
  const issues = [
    { ...issue('review', 'tests', 'Wrong owner'), worker: 'ops', id: 'old' },
    { ...issue('question', 'tests', 'Old request'), closed: 'Answered' },
    { ...issue('review', 'tests', 'Check build'), result: 'Pending build report' },
    issue('permission', 'ops', 'Allow ' + 'x'.repeat(300)),
    issue('decision change', 'qa', 'Policy changed'),
    issue('check', 'qa', 'Run the check'),
    { ...issue('dependency', 'guide', 'Cancelled input'), cancelledPrerequisites: [docs.id] },
  ]
  await show(children, issues)
  assert.match(await summary.innerText(), /waiting for 4 reports/i)
  assert.equal(await section.getByRole('button').count(), 0)
  await summary.press('Enter')
  const rows = section.locator('.rd-lead-child')
  await rows.first().waitFor()
  assert.equal(await rows.count(), children.length)
  const text = await section.innerText()
  assert.doesNotMatch(text, /Obsolete draft|Wrong owner|Old request/)
  for (const match of [/automatic/i, /manual/i, /cancelled/i, /Endpoints verified/, /src\/api.ts/, /Sam/])
    assert.match(text, match)
  assert.ok(await page.locator('.rd-body').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))

  for (const task of children) {
    const link = button(task.title)
    assert.equal(await link.count(), 1)
    await link.press('Enter')
    const calls = await events()
    assert.deepEqual(
      calls.map(({ kind, id }) => ({ kind, id })),
      [{ kind: 'task', id: task.id }],
    )
  }
  const policy = rows.filter({ hasText: qa.title })
  assert.equal(await policy.getByRole('button').count(), 1)
  assert.match(await policy.innerText(), /Review check/)
  assert.match(await policy.innerText(), /Review decision/)
  for (const [label, target] of [
    ['Review result', 'review-id'],
    ['Review permission', 'permission-id'],
    ['Review prerequisites', 'dependency-id'],
  ]) {
    assert.equal(await button(label).count(), 1)
    await button(label).press('Space')
    assert.deepEqual(await events(), [{ kind: 'issue', id: target }])
  }
  await show(children, [])
  assert.equal(await button(/Review permission|Review result|Review prerequisites/).count(), 0)
  // Multiple assignments can share one paused queue. Cancelled work supplies a
  // report to its own parent, yet still cannot provide a verified commit.
  const queued = child('second', 'Revise notes', 'queued', { worker: 'api' })
  await show(
    [docs, guide, queued, { ...queued, id: 'third' }],
    [],
    {
      workers: workers.map((w) => (w.id === 'api' ? { ...w, queuePaused: true } : w)),
    },
    { codeDeps: [docs.id] },
  )
  for (const [label, target] of [
    ['Edit lead prerequisites', { kind: 'task', id: 'release', tab: 'edit' }],
    ['Edit prerequisites', { kind: 'task', id: guide.id, tab: 'edit' }],
    ['Open paused queue', { kind: 'thread', id: 'api' }],
  ]) {
    const action = section.getByRole('button', { name: label, exact: true })
    assert.equal(await action.count(), 1)
    await action.press('Enter')
    assert.deepEqual(await events(), [target])
  }
  const budget = { ...issue('budget', 'second', 'Held'), id: 'budget:original', worker: 'api' }
  await show([queued, { ...queued, id: 'third' }], [budget], {
    usage: {
      waits: ['second', 'third'].map((task) => ({ root: 'original', task, worker: 'api', kind: 'turns' })),
    },
  })
  assert.match(await summary.innerText(), /2 need attention/)
  assert.match(await section.innerText(), /Shared budget hold/)
  assert.equal(await button('Review budget').count(), 1)
  await button('Review budget').click()
  assert.deepEqual(await events(), [{ kind: 'usage', id: budget.id }])

  const bulk = Array.from({ length: 50 }, (_, i) => ({ ...api, id: 'done' + i, title: 'Finished ' + i }))
  await show([...bulk, child('ops', 'Repair deployment', 'interrupted', { result: 'Obsolete data' })])
  assert.equal(await rows.count(), 51)
  assert.match(await rows.first().innerText(), /Open to resume/)
  assert.doesNotMatch(await section.innerText(), /Obsolete data/)
  assert.match(await summary.innerText(), /1 needs attention/)
  // Ambiguous old snapshots cannot authorize a jump or prove all reports are ready.
  await show([api, docs, tests, { ...tests, worker: 'api' }])
  assert.equal(await button(tests.title).count(), 0)
  assert.doesNotMatch(await summary.innerText(), /reports ready/i)
  assert.match(await summary.innerText(), /links are unavailable/i)
  assert.deepEqual(errors, [])
})
