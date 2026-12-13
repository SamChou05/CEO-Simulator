import assert from 'node:assert/strict'
import test from 'node:test'
import { assignments, capacity, decisionRows, missionProgress } from '../src/overview/summary.mjs'
import { derivedIssuePanel, gateAction, workGate } from '../src/attention/workGate.mjs'
import { workSignals } from '../src/overview/waits.mjs'

const task = (id, status, deps = []) => ({ id, title: id, worker: id, at: 1, status, deps })
const issue = (id, kind, at = 1) => ({ id, task: id, worker: id, title: 'Keep existing links?', kind, at })
function project(id) {
  return {
    id,
    workers: [],
    tasks: [],
    messages: [],
    events: [],
    issues: [],
  }
}

test('orders actual decisions by permission and transitive impact, including identical questions', () => {
  const api = project('api')
  api.tasks = [
    task('policy', 'blocked'),
    task('client', 'waiting', ['policy']),
    task('api', 'waiting', ['policy']),
    task('qa', 'waiting', ['client', 'api']),
    task('done', 'completed', ['qa']),
    task('links', 'blocked'),
  ]
  api.issues = [
    issue('links', 'question', 1),
    issue('policy', 'question', 2),
    { ...issue('closed', 'permission'), closed: 'Expired' },
  ]
  const web = project('web')
  web.issues = [issue('policy', 'question', 3), issue('access', 'approval', 4)]
  const { decisions, interruptions } = decisionRows([api, web])
  assert.deepEqual(
    decisions.map((r) => [r.project.id, r.panel.id, r.impact.length]),
    [
      ['web', 'access', 0],
      ['api', 'policy', 3],
      ['api', 'links', 0],
      ['web', 'policy', 0],
    ],
  )
  assert.deepEqual(
    decisions[1].impact.map((t) => t.id),
    ['client', 'api', 'qa'],
  )
  assert.equal(new Set(decisions.map((r) => r.key)).size, 4)
  assert.equal(interruptions.length, 0)
})

test('interruptions own a single recovery path across the task and all unconfirmed deliveries', () => {
  const p = project('web')
  p.tasks = [task('site', 'interrupted')]
  p.messages = ['first', 'extra', 'steer', 'other'].map((id) => ({
    id,
    text: id,
    to: 'site',
    kind: 'message',
    state: 'sent',
    failed: true,
    at: 1,
  }))
  p.issues = [{ ...issue('site', 'interrupted'), message: 'first', deliveries: ['extra', 'steer'] }]
  const { decisions, interruptions } = decisionRows([p])
  assert.equal(decisions.length, 0)
  assert.equal(interruptions.length, 1)
  assert.deepEqual(interruptions[0].panel, { kind: 'issue', id: 'site' })
  assert.deepEqual(interruptions[0].secondary.panel, { kind: 'task', id: 'site' })
  assert.deepEqual(
    workSignals([p], 100).map((r) => r.panel),
    [{ kind: 'message', id: 'other' }],
  )
  p.issues[0].closed = 'Reviewed'
  assert.equal(workSignals([p], 100).length, 5)
})

test('keeps budget and decision-change IDs intact and shows ordinary waits before ready work', () => {
  const p = project('web')
  const other = project('other')
  p.tasks = [
    task('ready', 'queued'),
    task('held', 'queued'),
    task('running', 'working'),
    task('gate', 'waiting'),
    task('qa', 'waiting', ['gate']),
  ]
  p.issues = [
    { ...issue('held', 'budget'), id: 'budget:task:root' },
    { ...issue('gate', 'decision change'), id: 'decision-change:gate' },
  ]
  other.tasks = [task('ready', 'failed')]
  const signals = workSignals([p, other], 100)
  assert.deepEqual(
    decisionRows([p]).decisions.map((r) => r.panel),
    [
      { kind: 'issue', id: 'decision-change:gate' },
      { kind: 'usage', id: 'budget:task:root' },
    ],
  )
  assert.deepEqual(
    assignments(p, signals).map((r) => r.panel.id),
    ['qa', 'running', 'ready'],
  )
  assert.deepEqual(assignments(other, signals), [])
})

test('a shared guidance hold and its downstream action open the exact handoff task', () => {
  const p = project('web')
  const handoff = task('stage:2', 'queued')
  const qa = task('qa', 'waiting', [handoff.id])
  p.tasks = [qa, handoff]
  const title = 'Review shared guidance for release'
  p.issues = [{ ...issue(handoff.id, 'decision change'), id: 'move-brief:' + handoff.id, title }]
  const [row] = decisionRows([p]).decisions
  assert.equal(row.label, 'Shared guidance changed')
  assert.deepEqual(row.panel, { kind: 'issue', id: 'move-brief:stage:2' })
  const target = { kind: 'task', id: handoff.id }
  assert.deepEqual(derivedIssuePanel(row.panel.id), target)
  assert.deepEqual(gateAction(p, workGate(p, qa)), {
    label: 'Review shared guidance',
    panel: target,
    hint: 'Prerequisite · ' + handoff.title,
  })
  p.issues[0].id = 'decision-change:' + handoff.id
  assert.equal(decisionRows([p]).decisions[0].label, 'Decision changed')
  assert.equal(gateAction(p, workGate(p, qa)).label, 'Review decision')
  assert.deepEqual(derivedIssuePanel(p.issues[0].id), target)
  assert.deepEqual(derivedIssuePanel('task-check:' + handoff.id), target)
  assert.deepEqual(derivedIssuePanel('budget:task:root'), { kind: 'usage', id: 'budget:task:root' })
  assert.equal(derivedIssuePanel('review:move-brief:stage:2'), undefined)
})

test('uses project turn reservations independently of team size, pauses and task counts', () => {
  const p = project('web')
  p.workerLimit = 30
  p.paused = true
  p.workers = [{ id: 'owner', run: {} }, { id: 'idle' }]
  assert.deepEqual(capacity(p), { active: 1, limit: undefined })
  p.usage = { workers: [{ active: true }, { active: true }], limits: { concurrent: 1 } }
  assert.deepEqual(capacity(p), { active: 2, limit: 1 })
  p.usage.limits.concurrent = 0
  assert.equal(capacity(p).limit, 0)
})

test('one mission budget request covers every held stage without repeating queued work', () => {
  const p = project('web')
  p.tasks = [task('docs', 'queued'), task('api', 'queued')]
  p.usage = {
    waits: p.tasks.map(({ id, worker }) => ({ kind: 'mission', root: 'mission:launch', worker, task: id })),
  }
  p.issues = [{ ...issue('api', 'budget'), id: 'budget:mission:launch' }]
  const signals = workSignals([p], 100)
  assert.deepEqual(signals, [])
  assert.deepEqual(assignments(p, signals), [])
  assert.deepEqual(
    decisionRows([p]).decisions.map((r) => r.panel),
    [{ kind: 'usage', id: 'budget:mission:launch' }],
  )
})

test('surfaces unfinished missions first and never infers completion for cancelled or unavailable stages', () => {
  const p = project('web')
  p.tasks = [task('a', 'completed'), task('b', 'cancelled'), task('c', 'waiting')]
  const mission = (at, ids) => ({ at, id: String(at), goal: 'Release', steps: ids.map((task) => ({ task })) })
  p.missions = [mission(3, ['a']), mission(1, ['a', 'b']), mission(2, ['a', 'b', 'c', 'missing'])]
  const rows = missionProgress(p)
  assert.deepEqual(
    rows.map((r) => r.id),
    ['2', '3', '1'],
  )
  assert.deepEqual(rows[0], {
    id: '2',
    at: 2,
    goal: 'Release',
    total: 4,
    complete: 1,
    cancelled: 1,
    missing: 1,
    active: true,
  })
  assert.equal(rows[2].complete, 1)
})

test('one mission row counts downstream work behind every held stage and keeps distinct direct links', () => {
  const p = project('release')
  p.tasks = [
    task('api', 'queued'),
    task('docs', 'queued'),
    task('review', 'waiting', ['docs']),
    task('ship', 'waiting', ['api', 'review']),
  ]
  p.usage = {
    waits: ['api', 'docs'].map((id) => ({ kind: 'mission', worker: id, root: 'mission:m', task: id })),
  }
  p.issues = [{ ...issue('api', 'budget'), id: 'budget:mission:m' }]
  const { decisions } = decisionRows([p])
  assert.equal(decisions.length, 1)
  const [row] = decisions
  assert.deepEqual(row.panel, { kind: 'usage', id: 'budget:mission:m' })
  assert.deepEqual(
    row.affected.map((t) => t.id),
    ['api', 'docs'],
  )
  assert.deepEqual(
    row.impact.map((t) => t.id),
    ['ship', 'review'],
  )
  assert.match(row.detail, /2 directly affected tasks/)
  assert.deepEqual(
    assignments(p, workSignals([p], 10)).map((r) => r.panel.id),
    ['review', 'ship'],
  )
})

test('message-only budget denial routes to the question sender and its dependent exactly once', () => {
  const p = project('support')
  p.tasks = [task('sender', 'waiting'), task('qa', 'waiting', ['sender'])]
  p.messages = [{ id: 'q', task: 'sender', kind: 'question', state: 'sent', from: 'sender', to: 'peer' }]
  p.issues = [{ ...issue('peer', 'budget'), id: 'budget:task:sender', task: undefined }]
  p.usage = { waits: [{ kind: 'turns', worker: 'peer', root: 'task:sender', message: 'q' }] }
  const [row] = decisionRows([p]).decisions
  assert.deepEqual(row.panel, { kind: 'usage', id: 'budget:task:sender' })
  assert.deepEqual(row.secondary.panel, { kind: 'task', id: 'sender' })
  assert.deepEqual(
    row.impact.map((t) => t.id),
    ['qa'],
  )
  assert.deepEqual(
    workSignals([p], 10).map((s) => s.panel.id),
    ['qa'],
  )
})

test('a repeated title keeps its queue position between paused and ordinary Overview rows', () => {
  const p = project('api')
  p.workers.push({ id: 'writer', queuePaused: true })
  p.tasks = ['a', 'b', 'c'].map((id) => ({
    ...task(id, 'queued'),
    worker: 'writer',
    title: id === 'b' ? 'Release notes' : 'Publish',
  }))
  const titles = () => assignments(p, workSignals([p], 100)).map((r) => r.title)
  const paused = titles()
  assert.deepEqual(paused, [
    'Queue position 1 of 3 · Publish',
    'Release notes',
    'Queue position 3 of 3 · Publish',
  ])
  p.workers[0].queuePaused = false
  assert.deepEqual(titles(), paused)
  p.tasks[0].status = 'working'
  assert.deepEqual(titles(), ['Publish', 'Release notes', 'Publish'])
})
