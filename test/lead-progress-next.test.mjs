import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('../src/details/leadReports.ts', import.meta.url))],
  bundle: true,
  format: 'esm',
  write: false,
})
const { leadReports } = await import('data:text/javascript,' + encodeURIComponent(outputFiles[0].text))

function fixture() {
  const child = (id, worker) => ({
    id,
    worker,
    title: 'Verify release',
    parent: 'ship',
    deps: [],
    status: 'waiting',
  })
  const a = child('first', 'api')
  const b = child('second', 'web')
  const parent = { id: 'ship', worker: 'lead', status: 'waiting', deps: [a.id, b.id] }
  const p = {
    id: 'store',
    tasks: [parent, a, b],
    workers: ['lead', 'api', 'web'].map((id) => ({ id, name: id === 'lead' ? 'Lead' : 'Sam' })),
    issues: [],
    messages: [],
  }
  const q = {
    id: 'ask',
    kind: 'question',
    task: a.id,
    from: a.worker,
    to: 'lead',
    state: 'received',
    text: 'Which branch?',
  }
  const issue = (kind, task) => ({
    id: kind + '-id',
    kind,
    task: task.id,
    worker: task.worker,
    title: 'Review release',
    at: 1,
  })
  return { a, b, p, q, issue, next: () => leadReports(p, parent).next }
}

test('permissions precede result reviews regardless of assignment order or repeated names', () => {
  for (const kind of ['permission', 'approval']) {
    const { a, b, p, issue, next } = fixture()
    a.status = b.status = 'blocked'
    const review = issue('review', a)
    const allow = issue(kind, b)
    p.issues = [review, allow]
    const before = structuredClone(p)
    const choice = next()
    assert.ok(choice)
    assert.equal(choice.task, b)
    assert.match(choice.owner, /web/)
    assert.match(choice.label, /permission/i)
    assert.deepEqual(choice.panel, { kind: 'issue', id: allow.id })
    assert.deepEqual(p, before)
    allow.closed = 'Resolved'
    b.status = 'working'
    assert.deepEqual(next().panel, { kind: 'issue', id: review.id })
    p.tasks.pop()
    p.tasks[0].deps = [a.id]
    assert.equal(next(), undefined, 'a single child already has visible actions')
  }
})

test('inspect a failed assignment before an unanswered question and open the exact check tab', () => {
  const { a, b, p, q, issue, next } = fixture()
  p.messages = [q]
  b.status = 'failed'
  assert.deepEqual(next().panel, { kind: 'task', id: b.id })
  b.status = 'completed'
  assert.deepEqual(next().panel, { kind: 'message', id: q.id })
  q.state = 'acted'
  a.requireCheck = true
  p.issues = [issue('check', a)]
  assert.deepEqual(next().panel, { kind: 'task', id: a.id, tab: 'checks' })
})

test('stale, ambiguous and parked questions cannot redirect a delegation shortcut', () => {
  const { a, b, p, q, next } = fixture()
  for (const fields of [
    { dismissed: true },
    { state: 'acted' },
    { from: b.worker },
    { task: 'old' },
    { kind: 'message' },
  ]) {
    p.messages = [{ ...q, ...fields }]
    assert.equal(next(), undefined)
  }
  p.messages = [q, { ...q, from: b.worker }]
  assert.equal(next(), undefined)
  p.messages = [{ ...q, state: 'sent' }]
  p.issues = [{ id: 'parked', kind: 'exchange', worker: q.to, deliveries: [q.id], at: 1 }]
  assert.equal(next(), undefined, 'the parent already links to the exchange')
  p.issues = []
  p.tasks.push({ ...a, worker: b.worker }, { ...b, id: 'third' })
  assert.equal(next(), undefined)
})
