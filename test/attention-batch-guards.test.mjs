import assert from 'node:assert/strict'
import test from 'node:test'
import { answerScope, decisionGroups, groupAnswer } from '../src/attention/decisions.mjs'
import { catchUp } from '../src/attention/catchup.mjs'

const title = 'Keep API_KEY valid for "A  B"?'
const pair = ['q1', 'q0']

function fixture(count = 3) {
  const workers = Array.from({ length: count }, (_, n) => ({
    id: 'w' + n,
    name: 'Agent ' + n,
    chat: [],
    run: { turn: 'turn-' + n, task: 't' + n },
  }))
  const tasks = workers.map(({ id }, n) => ({
    id: 't' + n,
    worker: id,
    title: 'Adapt client ' + n,
    context: 'Existing keys',
    status: 'blocked',
    deps: [],
  }))
  const issues = workers.map(({ id }, n) => ({
    id: 'q' + n,
    kind: 'question',
    at: 100 + n,
    worker: id,
    task: tasks[n].id,
    title: n ? title : '  ' + title + ' ',
    reason: 'Client ' + n,
    recommendation: n ? 'Yes' : 'No',
    method: 'relay',
    request: n,
    op: 'tool:' + id + ':abc',
  }))
  tasks.push({ id: 'qa', worker: 'qa', title: 'Run tests', status: 'waiting', deps: ['t1', 't0'] })
  return { id: 'p', name: 'API', workers, tasks, issues, messages: [], events: [] }
}

const groupOf = (p) => decisionGroups([p]).find((g) => g.issues.some((i) => i.id === 'q0'))

test('a shared reply links to one brief entry and preserves every unanswered request', () => {
  const p = fixture()
  const sources = p.issues.slice(0, 2).map((i) => {
    i.closed = 'Keep'
    return { issue: i.id, worker: i.worker, source: 'chat-' + i.id }
  })
  p.notes = [{ id: 'n', decision: true, issue: 'q0', sources, at: 110, text: title + ' Keep' }]
  p.events = [{ id: 'e', kind: 'decision', ref: 'q1', at: 111 }]
  const report = catchUp([p], 0)
  assert.deepEqual(
    report.map((r) => r.panel),
    [
      { kind: 'brief', id: 'n' },
      { kind: 'issue', id: 'q2' },
    ],
  )
  assert.equal(report[0].at, 111)
  assert.match(report[0].detail, /Keep$/)
  assert.deepEqual(catchUp([p], 111), [])
})

test('accepts reviewed plain Relay tool questions and sends exactly the selected IDs in selection order', () => {
  const p = fixture()
  const group = groupOf(p)
  const prior = structuredClone(group)
  const scope = answerScope(group)
  assert.ok(scope)
  const result = groupAnswer(group, scope, pair, '  Keep them.\nRotate in May.  ')
  assert.deepEqual(result, { ids: pair, title, answer: 'Keep them.\nRotate in May.' })
  assert.notEqual(result.ids, pair)
  assert.deepEqual(group, prior)
  // A live Relay tool may ask while delivering a message outside a task.
  for (const i of p.issues) delete i.task
  for (const w of p.workers) delete w.run.task
  assert.ok(answerScope(groupOf(p)))
})

test('matches active tool turns, imported questions, and demo routing without crossing execution modes', () => {
  const p = fixture()
  for (const issue of p.issues) delete issue.request
  assert.equal(answerScope(groupOf(p)), '')
  for (const worker of p.workers) delete worker.run
  assert.ok(answerScope(groupOf(p)))
  delete p.issues[0].task
  assert.equal(answerScope(groupOf(p)), '')
  p.demo = true
  assert.ok(answerScope(groupOf(p)))
  p.issues[0].request = 0
  assert.equal(answerScope(groupOf(p)), '')
})

test('bounds the selection, not the group, and rejects malformed or unknown IDs and blank answers', () => {
  const group = groupOf(fixture(26))
  const scope = answerScope(group)
  const all = group.issues.map((i) => i.id)
  assert.ok(groupAnswer(group, scope, all.slice(0, 25), 'Keep'))
  assert.ok(groupAnswer(group, scope, pair, 'Keep'))
  for (const ids of [
    null,
    'q0',
    [],
    ['q0'],
    ['q0', 'q0'],
    ['q0', undefined],
    ['q0', 42],
    ['q0', ''],
    ['q0', 'q1 '],
    ['q0', 'wrong'],
    all,
  ]) {
    assert.equal(groupAnswer(group, scope, ids, 'Keep'), undefined)
  }
  for (const answer of ['', '  \n ', null, 42])
    assert.equal(groupAnswer(group, scope, pair, answer), undefined)
  assert.equal(groupAnswer(undefined, scope, pair, 'Keep'), undefined)
  assert.equal(groupAnswer(group, '', pair, 'Keep'), undefined)
  assert.equal(answerScope(groupOf(fixture(1))), '')
})

test('preserves exact matching and individual review for permissions, peer, structured, and other requests', () => {
  const p = fixture(2)
  const unrelated = [
    { kind: 'approval' },
    { kind: 'permission' },
    { kind: 'input' },
    { kind: 'review' },
    { kind: 'failed' },
    { peerQuestion: true },
    { message: 'peer' },
    { questions: [] },
    { permissions: {} },
    { method: 'item/fileChange/requestApproval' },
    { method: 'item/tool/requestUserInput' },
    { title: title.toLowerCase() },
    { title: title.replace('A  B', 'A B') },
    { title: '   ' },
  ]
  const base = groupOf(p)
  const scope = answerScope(base)
  for (const [index, extra] of unrelated.entries()) {
    const issue = { ...p.issues[0], id: 'other' + index, ...extra }
    p.issues.push(issue)
    const groups = decisionGroups([p])
    const single = groups.find((g) => g.issues.includes(issue))
    assert.deepEqual(single.issues, [issue])
    assert.equal(answerScope(single), '')
    assert.equal(answerScope(groupOf(p)), scope)
    assert.equal(groupAnswer(groupOf(p), scope, ['q0', issue.id], 'Keep'), undefined)
    const forged = { ...base, issues: [...base.issues, issue] }
    assert.equal(answerScope(forged), '')
    assert.equal(groupAnswer(forged, scope, pair, 'Keep'), undefined)
  }
})

test('invalidates a review when any recipient or assignment changes, including unselected rows', () => {
  const group = groupOf(fixture())
  const scope = answerScope(group)
  for (const change of [
    (p) => (p.id = 'other'),
    (p) => (p.demo = true),
    (p) => (p.name = 'Moved'),
    (p) => (p.cwd = '/another'),
    (p) => (p.workers[2].name = 'Renamed'),
    (p) => (p.workers[1].codex = 'different'),
    (p) => (p.workers[1].run.turn = 'new-turn'),
    (p) => (p.issues[2].reason = 'New concern'),
    (p) => (p.issues[0].recommendation = 'Revised'),
    (p) => (p.issues[0].op = 'new-op'),
    (p) => (p.issues[1].request = 312),
    (p) => (p.issues[0].id = 'reopened'),
    (p) => (p.issues[2].closed = 'Yes'),
    (p) => (p.issues[0].title = title.toLowerCase()),
    (p) => (p.issues[2].kind = 'permission'),
    (p) => (p.tasks[1].context = 'Revised context'),
    (p) => (p.tasks[1].title = 'Revised assignment'),
    (p) => (p.tasks[2].files = 'keys.ts'),
    (p) => (p.tasks[3].status = 'completed'),
    (p) => p.issues.push({ ...p.issues[2], id: 'new' }),
  ]) {
    const p = fixture()
    change(p)
    const next = groupOf(p)
    assert.equal(groupAnswer(next, scope, pair, 'Keep'), undefined, String(change))
  }
})

test('rejects missing, ambiguous, stale or archived assignments even if the selected pair remains safe', () => {
  for (const change of [
    (p) => p.workers.pop(),
    (p) => (p.workers[2].archived = true),
    (p) => (p.workers[2].run.stop = 'cancel'),
    (p) => (p.workers[2].run.task = 'different'),
    (p) => delete p.workers[2].run,
    (p) => (p.tasks[0].status = 'completed'),
    (p) => (p.issues[2].task = 'gone'),
    (p) => (p.tasks[2].worker = 'w1'),
    (p) => (p.issues[2].id = 'q1'),
    (p) => (p.issues[2].id = ' '),
    (p) => p.issues.push({ ...p.issues[2], kind: 'permission' }),
    (p) => p.workers.push({ ...p.workers[2], archived: true }),
    (p) => p.tasks.push({ ...p.tasks[2], title: 'Conflicting assignment' }),
  ]) {
    const p = fixture()
    change(p)
    assert.equal(answerScope(groupOf(p)), '', String(change))
  }
  for (const change of [
    (p) => (p.issues[0] = { ...p.issues[0], kind: 'permission' }),
    (p) => (p.tasks[0] = { ...p.tasks[0], context: 'Different assignment' }),
    (p) => p.tasks.push({ id: 'new', worker: 'qa', deps: ['qa'], status: 'waiting' }),
  ]) {
    const group = groupOf(fixture())
    const scope = answerScope(group)
    change(group.project)
    assert.equal(groupAnswer(group, scope, pair, 'Keep'), undefined, String(change))
  }
})

test('preserves a review through unrelated activity, clock changes and snapshot reordering', () => {
  const p = fixture()
  const scope = answerScope(groupOf(p))
  p.tasks[3].deps.reverse()
  p.workers[0].chat.push({ text: 'progress' })
  p.events.push({ kind: 'reply' })
  p.tasks.push({ id: 'other', worker: 'w1', title: 'Other', deps: [], status: 'queued' })
  p.issues[1].at += 20
  p.tasks.reverse()
  p.issues.reverse()
  p.workers.reverse()
  const next = groupOf(p)
  assert.equal(answerScope(next), scope)
  assert.ok(groupAnswer(next, scope, pair, 'Keep'))
})
