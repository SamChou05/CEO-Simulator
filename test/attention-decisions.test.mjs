import assert from 'node:assert/strict'
import test from 'node:test'
import { decisionGroups, impactedTasks, nextDecision, rankedDecisions } from '../src/attention/decisions.mjs'

const task = (id, deps = [], extra) => ({ id, worker: id, title: id, status: 'waiting', deps, ...extra })
const issue = (id, extra) => ({
  id,
  kind: 'question',
  worker: id,
  task: id,
  title: 'Keep existing API tokens valid?',
  at: 10,
  ...extra,
})
const project = (extra) => ({ id: 'web', workers: [], tasks: [], issues: [], messages: [], ...extra })
const ids = (items) => items.map((item) => item.id)

test('matches full questions per project and keeps every source, recommendation and assignment', () => {
  const p = project({
    tasks: [task('backend'), task('mobile'), task('qa', ['backend', 'mobile'])],
    issues: [
      issue('mobile', { recommendation: 'Yes' }),
      issue('backend', { at: 4, title: ' Keep existing API tokens valid? ', recommendation: 'No' }),
      issue('again', { task: 'backend' }),
      issue('closed', { closed: 'No' }),
    ],
  })
  const other = project({ id: 'api', issues: [issue('mobile')] })
  const before = structuredClone(p)
  const groups = decisionGroups([other, p])
  assert.equal(groups.length, 2)
  assert.equal(groups[0].project, p)
  assert.deepEqual(ids(groups[0].issues), ['backend', 'again', 'mobile'])
  assert.equal(groups[0].at, 4)
  assert.equal(groups[0].issues[0].recommendation, 'No')
  assert.equal(groups[0].issues[2].recommendation, 'Yes')
  assert.deepEqual(ids(groups[0].tasks), ['backend', 'mobile'])
  assert.deepEqual(ids(groups[0].blocked), ['qa'])
  assert.notEqual(groups[0].key, groups[1].key)
  assert.deepEqual(p, before)
})

test('keeps distinct identifiers, literals, truncated peer questions and structured answers separate', () => {
  const issues = [
    issue('upper', { title: 'Rename API_KEY?' }),
    issue('lower', { title: 'Rename api_key?' }),
    issue('space', { title: 'Keep "a b"?' }),
    issue('double', { title: 'Keep "a  b"?' }),
    issue('peer-1', { message: 'm1' }),
    issue('peer-2', { message: 'm2' }),
    issue('structured-1', { questions: [{ id: 'opt' }] }),
    issue('structured-2', { questions: [{ id: 'opt' }] }),
    ...['review', 'overlap', 'failed', 'input', 'interrupted', 'dependency', 'delivery'].flatMap((kind) => [
      issue(kind + '1', { kind }),
      issue(kind + '2', { kind }),
    ]),
  ]
  const groups = decisionGroups([project({ issues })])
  assert.equal(groups.length, issues.length)
  assert.ok(groups.every((group) => group.issues.length === 1))
})

test('every open approval ranks first and stands alone regardless of worker, scope, command or demo state', () => {
  const permission = { kind: 'permission', title: 'Allow this command?', reason: 'npm test' }
  const approvals = [
    issue('missing', permission),
    issue('archived', permission),
    issue('changed', { ...permission, reason: 'npm run build' }),
    issue('scope', { ...permission, reason: 'npm test\nRequested root: /different' }),
  ]
  const p = project({
    workers: [{ id: 'archived', archived: true }],
    issues: [issue('api'), ...approvals, issue('expired', { ...permission, closed: 'Expired' })],
    tasks: [task('api'), task('client', ['api']), task('qa', ['client'])],
    paused: true,
  })
  const demo = project({ id: 'demo', demo: true, issues: [issue('missing', permission), issue('test')] })
  const groups = decisionGroups([demo, p])
  const requests = groups.slice(0, 5)
  assert.deepEqual(ids(requests.slice(0, 4).flatMap((g) => g.issues)).sort(), ids(approvals).sort())
  assert.ok(requests.every((g) => g.issues.length === 1 && g.issues[0].kind === 'permission'))
  assert.equal(requests[4].project, demo)
  assert.equal(groups[5].issues[0].id, 'api')
  assert.equal(new Set(groups.map((g) => g.key)).size, 7)
})

test('compares downstream impact then age with deterministic ties across snapshot order', () => {
  const p = project({
    issues: ['b', 'a', 'old', 'bigger', 'small'].map((id) =>
      issue(id, { title: id, at: id === 'old' ? 1 : 5 }),
    ),
    tasks: [
      ...['a', 'b', 'old', 'bigger', 'small'].map((id) => task(id)),
      task('x', ['bigger']),
      task('y', ['x', 'small']),
    ],
  })
  const order = () => decisionGroups([p]).map((g) => g.issues[0].id)
  assert.deepEqual(order(), ['bigger', 'small', 'old', 'a', 'b'])
  p.issues.reverse()
  p.tasks.reverse()
  assert.deepEqual(order(), ['bigger', 'small', 'old', 'a', 'b'])
})

test('traces live result, code and delegated waits across diamonds and cycles without counting roots', () => {
  const p = project({
    tasks: [
      task('lead', ['api'], { status: 'working' }),
      task('api', ['release'], { parent: 'lead' }),
      task('ui', [], { codeDeps: ['api'] }),
      task('qa', ['ui', 'api']),
      task('child', ['qa'], { parent: 'review' }),
      task('review', [], { status: 'working' }),
      task('release', ['review', 'lead']),
      task('cancelled', ['api'], { status: 'cancelled' }),
      task('complete', ['ui'], { status: 'completed' }),
      task('unrelated', ['complete', 'cancelled']),
    ],
  })
  assert.deepEqual(ids(impactedTasks(p, ['api', 'ui', 'api'])).sort(), [
    'child',
    'lead',
    'qa',
    'release',
    'review',
  ])
  assert.deepEqual(impactedTasks(p, ['missing', 'cancelled', 'complete']), [])
})

test('a failed peer delivery holds the sender until the question is answered or dismissed', () => {
  const message = { id: 'm', task: 'sender', state: 'sent', kind: 'question', failed: true }
  const p = project({
    tasks: [task('sender'), task('qa', ['sender'])],
    messages: [message],
    issues: [issue('delivery', { kind: 'delivery', message: 'm', task: undefined })],
  })
  const [group] = decisionGroups([p])
  assert.deepEqual(ids(group.tasks), ['sender'])
  assert.deepEqual(ids(group.blocked), ['qa'])
  message.dismissed = true
  assert.deepEqual(decisionGroups([p])[0].tasks, [])
})

test('one exchange links the senders of all open held questions, even after an ordinary note', () => {
  const question = (id, task, extra) => ({ id, task, from: task, kind: 'question', state: 'sent', ...extra })
  const p = project({
    tasks: [task('a'), task('b'), task('next', ['a', 'b']), task('other')],
    messages: [
      { id: 'note', kind: 'message', task: 'other', state: 'sent' },
      question('one', 'a'),
      question('two', 'a'),
      question('three', 'b'),
      question('dismissed', 'other', { dismissed: true }),
      question('answered', 'other', { state: 'acted' }),
      question('stale', 'other', { from: 'former-owner' }),
    ],
  })
  p.issues = [
    issue('exchange:1', { kind: 'exchange', task: undefined, message: 'note', deliveries: ids(p.messages) }),
  ]
  const groups = decisionGroups([p])
  assert.equal(groups.length, 1)
  assert.deepEqual(ids(groups[0].tasks), ['a', 'b'])
  assert.deepEqual(ids(groups[0].blocked), ['next'])
})

test('budget impact merges matching denied assignments and asking tasks without counting capacity or other roots', () => {
  const root = 'mission:release'
  const waiting = (id, extra) => ({ kind: 'mission', root, worker: id, task: id, ...extra })
  const p = project({
    tasks: [
      ...['qa', 'web', 'other', 'slot'].map((id) => task(id, [], { status: 'queued' })),
      task('ask'),
      task('shared', ['qa', 'web']),
      task('publish', ['shared', 'ask']),
    ],
    issues: [issue('budget:' + root, { kind: 'budget', task: 'qa', worker: 'qa' })],
    messages: [{ id: 'question', task: 'ask', from: 'ask', to: 'docs', kind: 'question', state: 'sent' }],
    usage: {
      waits: [
        waiting('qa'),
        waiting('web'),
        waiting('docs', { task: undefined, message: 'question' }),
        waiting('slot', { kind: 'capacity' }),
        waiting('other', { root: 'mission:other' }),
      ],
    },
  })
  const before = structuredClone(p)
  const [group] = decisionGroups([p])
  assert.deepEqual(ids(group.tasks), ['qa', 'web', 'ask'])
  assert.deepEqual(ids(group.blocked), ['shared', 'publish'])
  assert.deepEqual(p, before)
  p.usage.waits = []
  assert.deepEqual(ids(decisionGroups([p])[0].tasks), ['qa'])
})

test('individual requests rank independently of question groups and include code-only dependents', () => {
  const p = project({
    tasks: [
      task('api', [], { parent: 'lead' }),
      task('lead'),
      task('web'),
      task('client', [], { codeDeps: ['api'] }),
      task('qa', ['client', 'web']),
      task('failed'),
      task('waiting', ['failed']),
      task('cancelled', ['web'], { status: 'cancelled' }),
    ],
    issues: [
      issue('web', { at: 1 }),
      issue('api'),
      issue('closed', { closed: 'Yes' }),
      issue('failed', { kind: 'failed', at: 0 }),
      issue('grant', { kind: 'permission', at: 20 }),
    ],
  })
  const group = decisionGroups([p]).find((row) => row.issues.length === 2)
  assert.deepEqual(ids(group.issues), ['web', 'api'])
  const order = () => rankedDecisions([p]).map(({ issue, impact }) => [issue.id, ids(impact).sort()])
  const expected = [
    ['grant', []],
    ['api', ['client', 'lead', 'qa']],
    ['web', ['qa']],
    ['failed', ['waiting']],
  ]
  assert.deepEqual(order(), expected)
  p.tasks.reverse()
  p.issues.reverse()
  assert.deepEqual(order(), expected)
})

test('automatic navigation waits for live turn controls but never discards evidence', () => {
  const run = { task: 'api', turn: 'turn', stop: 'cancel', stopIssue: 'hold' }
  const request = issue('api', { kind: 'input', request: 0 })
  const hold = issue('hold', { worker: 'api', task: 'api', turn: 'turn', kind: 'stop' })
  const recovery = issue('recover', { kind: 'interrupted', closed: 'Dismiss' })
  const p = project({
    workers: [{ id: 'api', run }],
    tasks: [task('api', [], { status: 'blocked' }), task('client', ['api'])],
    issues: [request, hold, recovery],
  })
  const next = () => nextDecision(rankedDecisions([p]))?.issue
  assert.equal(next(), hold)
  delete recovery.closed
  run.checkingStop = true
  assert.equal(next(), recovery)
  delete run.checkingStop
  hold.turn = 'replaced'
  assert.equal(next(), recovery)
  hold.closed = 'Interrupted'
  delete run.stop
  run.finishing = true
  assert.equal(next(), recovery)
  recovery.closed = 'Dismiss'
  // With no ready alternative, retain the original inspection path.
  assert.equal(next(), request)
  request.closed = 'Expired'
  assert.equal(next(), undefined)
})

test('Next returns to a changed decision when its assignment can confirm again', () => {
  const api = task('api', [], { status: 'working' })
  const changed = issue('decision-change:api', { worker: 'api', task: 'api', kind: 'decision change' })
  const other = issue('other')
  const agent = { id: 'api', queuePaused: true, run: { task: 'api' } }
  const p = project({
    paused: true,
    workers: [agent, { id: 'other' }],
    tasks: [api, task('release', ['api']), task('other')],
    issues: [changed, other],
  })
  const next = () => nextDecision(rankedDecisions([p])).issue
  assert.equal(rankedDecisions([p])[0].issue, changed)
  assert.equal(next(), other)
  assert.equal(nextDecision(decisionGroups([p])).issues[0], other)
  api.status = 'waiting'
  assert.equal(next(), other)
  delete agent.run
  assert.equal(next(), changed)
  assert.equal(nextDecision(decisionGroups([p])).issues[0], changed)
})
