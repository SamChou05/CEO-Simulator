import assert from 'node:assert/strict'
import test from 'node:test'
import { decisionGroups, impactedTasks } from '../src/attention/decisions.mjs'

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
