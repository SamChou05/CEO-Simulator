import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion } from '../server/assignment-version.mjs'
import { missionVersion } from '../server/missions/authority.mjs'
import { moveBriefAlerts } from '../server/move-brief-gate.mjs'
import { briefReceipt } from '../server/project-brief.mjs'
import { answerScope, decisionGroups, rankedDecisions } from '../src/attention/decisions.mjs'
import { guidanceCueFor } from '../src/overview/summary.mjs'
import { guidanceGroups } from '../src/attention/guidanceGroups.mjs'

function fixture() {
  const p = {
    id: 'docs',
    brief: { goals: 'Publish' },
    briefRevision: 3,
    notes: ['style', 'scope'].map((id) => ({ id, text: id, decision: true, revision: 2 })),
    workers: ['source', 'a', 'b', 'c'].map((id) => ({ id, name: id })),
  }
  const prior = () => ({ ...briefReceipt(p), revision: 1 })
  p.tasks = ['a', 'b', 'c'].map((worker) => {
    const attempt = 'old-' + worker
    return {
      id: 'task-' + worker,
      title: 'Review',
      at: 1,
      worker,
      status: 'waiting',
      attempts: [{ id: attempt, worker: 'source', status: 'interrupted' }],
      moveNote: { worker, attempt, holdForBrief: true, previewMatched: true, atMove: prior() },
    }
  })
  for (const w of p.workers) w.missionVersion = missionVersion(p, w)
  for (const task of p.tasks) task.assignmentVersion = assignmentVersion(task)
  p.issues = moveBriefAlerts(p).reverse()
  return p
}

function checkGroup(p, members, reason) {
  const matches = guidanceGroups(p)
  assert.equal(matches.size, members.length, reason)
  if (!members.length) return
  const group = matches.get(members[0])
  assert.deepEqual(group, members)
  for (const [i, issue] of members.entries()) {
    assert.equal(group[i], issue)
    assert.equal(matches.get(issue), group)
    assert.equal(matches.has({ ...issue }), false)
  }
}

test('matching holds share one array in alert order, independent of object property order', () => {
  const p = fixture()
  const prior = p.tasks[0].moveNote.atMove
  prior.decisions = prior.decisions.map(({ id, revision }) => ({ revision, id }))
  const members = [...p.issues]
  p.issues.splice(1, 0, { ...members[0], id: 'decision-change:task-c' })
  checkGroup(p, members)
})

test('ambiguous records and ineligible holds leave only the other exact pair', () => {
  for (const change of [
    (p, i) => p.issues.push({ ...i, closed: true }),
    (p, i, t) => p.tasks.push({ id: t.id, status: 'completed' }),
    (p, i, t, w) => p.workers.push({ ...w, archived: true }),
    (p, i) => (i.closed = true),
    (p, i) => (i.worker = 'b'),
    (p, i, t) => delete t.assignmentVersion,
    (p, i, t, w) => delete w.missionVersion,
    (p, i, t, w) => (w.archived = true),
    (p, i, t, w) => (w.threadAccountMismatch = true),
    (p, i, t) => (t.decisionRefs = [{ id: 'style', revision: 2 }]),
    (p, i, t) => t.moveNote.atMove.decisions.reverse(),
    (p, i, t) => (t.moveNote.atMove.decisions[0].revision = 1),
  ]) {
    const p = fixture()
    const [issue, ...others] = p.issues
    const task = p.tasks.find((row) => row.id === issue.task)
    const worker = p.workers.find((row) => row.id === issue.worker)
    change(p, issue, task, worker)
    checkGroup(p, others, String(change))
  }
})

test('regroup by the latest confirmation, dropping singletons and already-current reviews', () => {
  const p = fixture()
  const [c, b, a] = p.issues
  const confirm = (task, revision) => {
    task.moveNote.confirmedBrief = { ...briefReceipt(p), revision }
    task.assignmentVersion = assignmentVersion(task)
  }
  checkGroup(p, [c, b, a])
  confirm(p.tasks[0], 2)
  checkGroup(p, [c, b])
  confirm(p.tasks[1], 2)
  checkGroup(p, [b, a])
  confirm(p.tasks[1], 3)
  checkGroup(p, [])
})

test('large groups keep exact routes, permission priority and a single count for shared downstream work', () => {
  const p = fixture()
  p.messages = []
  const [template] = p.tasks
  p.tasks = Array.from({ length: 26 }, (_, index) => {
    const task = structuredClone(template)
    task.id = 'same-prefix-' + index + '-same-suffix'
    task.attempts[0].id = task.moveNote.attempt = 'old-' + task.id
    task.deps = []
    task.assignmentVersion = assignmentVersion(task)
    return task
  })
  const dependent = { id: 'collect', status: 'queued', worker: 'c', deps: p.tasks.map((t) => t.id) }
  const permission = { kind: 'permission', at: 2, id: 'access', worker: 'b' }
  p.tasks.push(dependent)
  p.issues = [...moveBriefAlerts(p), permission]
  const [first, group, extra] = decisionGroups([p])
  assert.deepEqual(first.issues, [permission])
  assert.equal(extra, undefined)
  assert.deepEqual(group.blocked, [dependent])
  assert.equal(group.issues.length, 26)
  assert.equal(answerScope(group), '')
  assert.equal(rankedDecisions([p]).length, 27)
  const cue = guidanceCueFor([p])
  assert.equal(cue(p, permission), undefined)
  for (const issue of group.issues) {
    assert.equal(cue(p, issue), '#' + issue.task + ' · Review together · up to 25 of 26 tasks')
  }
})

test('short task labels remain distinct across different changes in the same project', () => {
  const p = fixture()
  const [base] = p.tasks
  p.tasks = ['10000000-A', '20000000-B', '10000000-C', '20000000-D'].map((id, i) => {
    const task = structuredClone(base)
    task.id = id
    task.attempts[0].id = task.moveNote.attempt = 'old-' + id
    task.moveNote.atMove.revision = i < 2 ? 1 : 2
    task.assignmentVersion = assignmentVersion(task)
    return task
  })
  p.issues = moveBriefAlerts(p)
  const cue = guidanceCueFor([p])
  assert.equal(new Set(p.issues.map((issue) => cue(p, issue))).size, 4)
})
