import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { detailsPage } from './helpers/details-page.mjs'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/details/dependencyPath.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { taskPath } = await import(
  'data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64')
)
const task = (id, worker, deps = [], extra) => ({
  id,
  title: id,
  worker,
  at: 1,
  status: 'waiting',
  deps,
  ...extra,
})
function fixture() {
  const root = task('Release', 'Bea', ['Build', 'Test'])
  const question = {
    id: 'ask',
    kind: 'question',
    task: 'Migrate',
    from: 'Dev',
    to: 'Lin',
    text: 'Which region is first?',
    at: 1,
    state: 'sent',
  }
  const issue = {
    id: 'access',
    kind: 'permission',
    title: 'Read staging logs?',
    worker: 'Ada',
    task: 'API',
    at: 1,
  }
  const p = {
    id: 'shop',
    name: 'Storefront',
    cwd: '/fixture',
    notes: [],
    events: [],
    issues: [issue],
    messages: [question],
    workers: ['Ada', 'Bea', 'Cy', 'Dev', 'Lin'].map((id, skin) => ({
      id,
      name: id,
      skin,
      chat: [],
      role: 'Engineer',
      queuePaused: id === 'Lin',
    })),
    tasks: [
      root,
      task('Build', 'Cy', ['API'], { codeDeps: ['API'] }),
      task('Test', 'Bea', ['API']),
      task('API', 'Ada', [], { status: 'blocked' }),
      task('Migrate', 'Dev', [], { parent: 'Build' }),
      task('Publish', 'Cy', ['Release']),
      task('Announce', 'Lin', ['Release', 'Publish']),
    ],
  }
  return { p, root, question, issue }
}

test('one row for a shared dependency, implicit delegates and transitive consumers', () => {
  const { p, root, question, issue } = fixture()
  p.messages.push(
    { ...question, id: 'answered', state: 'acted' },
    { ...question, id: 'dismissed', dismissed: true },
    { ...question, id: 'former', from: 'Bea' },
    { ...question, id: 'info', kind: 'message' },
  )
  p.issues.push({ ...issue, id: 'closed', closed: 'Done' }, { ...issue, id: 'former', worker: 'Cy' })
  p.tasks.push(task('Former', 'Cy', ['Release'], { status: 'completed' }), task('Unrelated', 'Ada'))
  const before = structuredClone(p)
  const path = taskPath(p, root)
  assert.deepEqual(
    path.upstream.map((s) => s.task.id),
    ['Build', 'Test', 'API', 'Migrate'],
  )
  assert.deepEqual(
    path.upstream[2].requiredBy.map((link) => link.label),
    ['Code for', 'Result for'],
  )
  assert.deepEqual(
    path.downstream.map((t) => t.id),
    ['Publish', 'Announce'],
  )
  assert.deepEqual(path.questions, [question])
  assert.deepEqual(
    path.requests.map((g) => g.issue),
    [issue],
  )
  assert.equal(path.cyclic, false)
  assert.deepEqual(p, before)
})

test('cancelled children count only as reports to their own lead; missing and ambiguous IDs never route', () => {
  const { p, root, question } = fixture()
  const child = task('Delegate', 'Cy', [], { parent: root.id, status: 'cancelled' })
  const other = task('Other', 'Dev', [child.id, 'missing', 'duplicate'])
  p.tasks = [root, child, other, task('duplicate', 'Bea'), task('duplicate', 'Ada')]
  root.deps = [child.id]
  assert.equal(taskPath(p, root), undefined)
  p.messages.push({ ...question, from: root.worker, task: root.id })
  assert.equal(taskPath(p, root), undefined)
  const path = taskPath(p, other)
  assert.equal(path.repairs.get(other).length, 3)
  assert.deepEqual(path.upstream, [])
  const simple = task('Simple', 'Cy', [root.id])
  p.tasks.push(simple)
  assert.equal(taskPath(p, simple), undefined)
})

test('shared limits and held questions link once to their matching upstream requests', () => {
  const { p, root, issue, question } = fixture()
  for (const t of p.tasks) if (['Build', 'Test'].includes(t.id)) t.status = 'queued'
  p.usage = {
    waits: [
      { kind: 'turns', root: 'pool', task: 'Build', worker: 'Cy' },
      { kind: 'turns', root: 'pool', task: 'Test', worker: 'Bea' },
    ],
  }
  const budget = { id: 'budget:pool', kind: 'budget', worker: 'Lin', at: 2 }
  const exchange = { id: 'exchange', kind: 'exchange', worker: 'Lin', at: 3, deliveries: [question.id] }
  p.issues.push(budget, exchange)
  assert.deepEqual(
    taskPath(p, root, issue.id)
      .requests.map((g) => g.issue.id)
      .sort(),
    [budget.id, exchange.id],
  )
  question.dismissed = true
  p.usage.waits = []
  assert.deepEqual(taskPath(p, root, issue.id).requests, [])
})

test('long chains are iterative, and a circular edge never re-lists the current task', () => {
  const { p } = fixture()
  p.tasks = Array.from({ length: 4000 }, (_, i) => task(String(i), 'Bea', i ? [String(i - 1)] : []))
  const root = p.tasks.at(-1)
  assert.equal(taskPath(p, root).upstream.length, 3999)
  p.tasks[0].deps = [root.id]
  const path = taskPath(p, root)
  assert.equal(path.cyclic, true)
  assert.equal(path.upstream.length, 3999)
  assert.equal(path.downstream.length, 0)
})

test('task details open exact decisions, questions, paused agents and affected tasks by keyboard', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  await page.evaluate(() => (document.querySelector('.shade').className = 'shade panel-task'))
  const { p, root, question, issue } = fixture()
  const review = {
    ...issue,
    kind: 'review',
    id: 'second',
    title: 'Accept tests?',
    task: 'Test',
    worker: 'Bea',
  }
  p.issues.push(review)
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'task', id: root.id }])
  const toggle = page.getByRole('button', { name: /^Dependency path/ })
  const region = page.getByRole('region', { name: 'Dependency path' })
  const button = (name) => region.getByRole('button', { name })
  const events = () => page.evaluate(() => window.events)
  await show()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await region.waitFor()
  await page.keyboard.press('Tab')
  assert.equal(await page.getByRole('button', { name: /Review permission/ }).count(), 1)
  assert.equal(await page.getByRole('button', { name: /^Build/ }).count(), 1)
  assert.ok(await button(/Review result/).evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await button(/Which region/).click()
  await button(/Lin’s queue is paused/).click()
  await button(/^API/).click()
  await button(/^Publish/).click()
  assert.deepEqual(await events(), [
    { kind: 'issue', id: review.id },
    { kind: 'message', id: question.id },
    { kind: 'thread', id: 'Lin' },
    { kind: 'task', id: 'API' },
    { kind: 'task', id: 'Publish' },
  ])
  assert.match(await button(/^Build/).innerText(), /Waiting for Ada \+ Dev/)
  assert.equal(await button(/^API/).count(), 1)
  assert.match(await button(/^API/).innerText(), /Code for Build · Result for Test/)
  for (const width of [320, 1300]) {
    await page.setViewportSize({ width, height: 860 })
    assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  question.state = 'received'
  issue.closed = 'Allowed'
  review.closed = 'Accepted'
  await show()
  assert.equal(await button(/Review result/).count(), 0)
  assert.equal(await button(/Received/).count(), 1)
  question.state = 'acted'
  p.paused = true
  const producer = p.tasks.find((t) => t.id === 'API')
  producer.status = 'completed'
  const receiver = p.tasks.find((t) => t.id === 'Build')
  receiver.deps.push('Migrate')
  Object.assign(receiver, {
    requireCheck: true,
    checkAfterDelegation: true,
    checkWaitingForReports: true,
    checkReason: 'Review and run a check in the assigned checkout.',
  })
  await show()
  assert.doesNotMatch(await button(/^Build/).innerText(), /Review and run a check/)
  assert.match(await button(/^Build/).innerText(), /Check available after delegated work finishes/)
  p.tasks.find((t) => t.id === 'Migrate').status = 'completed'
  delete receiver.checkWaitingForReports
  await show()
  assert.match(await button(/^Build/).innerText(), /Review and run a check/)
  receiver.waitReason = 'Commit missing in this checkout'
  await show()
  assert.ok(await region.getByText(/project queue is paused/).isVisible())
  assert.match(await button(/^Build/).innerText(), /Commit missing in this checkout/)
  assert.equal(await button(/^API/).count(), 0)
  p.tasks = [root]
  root.deps = ['gone']
  await show()
  await button(/Edit prerequisites/).click()
  assert.deepEqual((await events()).at(-1), { kind: 'task', id: root.id, tab: 'edit' })
  root.deps = []
  await show()
  assert.equal(await toggle.count(), 0)
  assert.deepEqual(errors, [])
})

test('same-name question recipients keep exact receipt links and only a verified Inbox cue', async (t) => {
  const ui = await detailsPage(t)
  if (!ui) return
  const { page, errors } = ui
  const { p, question } = fixture()
  for (const w of p.workers) {
    if (['Dev', 'Lin', 'Cy'].includes(w.id)) w.name = 'Platform Writer'
    w.chat.push({ id: 'private', role: 'agent', at: 2, text: 'PRIVATE FINAL' })
  }
  Object.assign(question, { state: 'received', receivedAt: 2, attempt: 'read' })
  const other = { ...question, id: 'similar', to: 'Cy', attempt: 'second' }
  p.messages.unshift(other)
  const issue = {
    id: 'review',
    kind: 'question',
    peerQuestion: true,
    worker: question.from,
    message: question.id,
    task: question.task,
    title: question.text,
    at: 3,
  }
  p.issues.push(issue)
  const show = () => page.evaluate((data) => window.show(data), [p, { kind: 'task', id: question.task }])
  const button = (name) => page.getByRole('button', { name })
  const toggle = button(/^Dependency path/)
  const path = page.getByRole('region', { name: 'Dependency path' })
  const cues = button(/Answer in Inbox/)
  await show()
  await toggle.focus()
  await page.keyboard.press('Tab')
  const waiting = button(/^Waiting for Platform Writer · Cy$/)
  assert.equal(await waiting.count(), 1)
  assert.ok(await waiting.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await page.keyboard.press('Tab')
  p.workers.reverse()
  await show()
  assert.equal(await cues.count(), 1)
  assert.match(await cues.innerText(), /Platform Writer · Lin/)
  assert.ok(await cues.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  await toggle.press('Enter')
  await path.waitFor()
  await page.keyboard.press('Tab')
  const ordinary = path.getByRole('button', {
    name: /Platform Writer · Dev → Platform Writer · Cy · Received/,
  })
  assert.ok(await ordinary.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Tab')
  assert.equal(await cues.count(), 1)
  assert.match(
    await cues.innerText(),
    /Platform Writer · Dev → Platform Writer · Lin · Received · Answer in Inbox/,
  )
  assert.ok(await cues.evaluate((el) => document.activeElement === el))
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.events), [
    { kind: 'message', id: other.id },
    { kind: 'message', id: question.id },
    { kind: 'message', id: question.id },
  ])
  assert.doesNotMatch(await path.innerText(), /PRIVATE FINAL/)
  assert.ok(await path.evaluate((el) => el.scrollWidth <= el.clientWidth))
  p.issues.push({ ...issue, id: 'conflict' })
  await show()
  assert.equal(await cues.count(), 0)
  p.issues.pop()
  issue.id = 'bad issue'
  await show()
  assert.equal(await cues.count(), 0)
  issue.id = 'review'
  const specialist = p.workers.find((w) => w.id === question.to)
  specialist.id = question.to = 'bad worker'
  await show()
  assert.equal(await cues.count(), 0)
  specialist.id = question.to = 'Lin'
  await show()
  assert.equal(await cues.count(), 1)
  issue.closed = 'Resolved'
  await show()
  assert.equal(await cues.count(), 0)
  await toggle.press('Enter')
  assert.equal(await cues.count(), 0)
  assert.deepEqual(errors, [])
})
