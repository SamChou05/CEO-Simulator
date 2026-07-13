import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentVersion, checkAssignmentVersion } from '../server/assignment-version.mjs'
import { answerScope, decisionGroups, groupAnswer } from '../src/attention/decisions.mjs'

const evidence = () => ({ kind: 'files', text: 'src/a.ts#L1\nreturn 1', edited: false })
const assignment = (id) => ({ id, worker: id, title: 'Inspect ' + id, status: 'blocked', deps: [] })
const changes = {
  kind: (t) => (t.evidence.kind = 'terminal'),
  text: (t) => (t.evidence.text = t.evidence.text.replace('return 1', 'return 2')),
  edited: (t) => (t.evidence.edited = true),
  removal: (t) => (t.evidence = null),
}

test('in-place evidence changes invalidate the cached assignment and reject stale edits', () => {
  for (const [field, change] of Object.entries(changes)) {
    const task = { ...assignment('a'), evidence: evidence() }
    const expectedAssignmentVersion = assignmentVersion(task)
    change(task)
    assert.throws(() => checkAssignmentVersion(task, { expectedAssignmentVersion }), /changed/, field)
    const current = assignmentVersion(task)
    assert.equal(current, assignmentVersion(structuredClone(task)), field)
    checkAssignmentVersion(task, { expectedAssignmentVersion: current })
  }
})

test('empty evidence preserves legacy versions and property order does not affect attached evidence', () => {
  const task = assignment('a')
  // Captured from the pre-evidence version of this assignment.
  const legacy = '1e084990d08e8d614788ade241711649'
  assert.equal(assignmentVersion(task), legacy)
  task.evidence = evidence()
  const attached = assignmentVersion(task)
  assert.notEqual(attached, legacy)
  const { kind, text, edited } = task.evidence
  task.evidence = { edited, text, kind }
  assert.equal(assignmentVersion(task), attached)
  task.evidence = null
  assert.equal(assignmentVersion(task), legacy)
})

function project() {
  const tasks = ['a', 'b'].map(assignment)
  const issues = tasks.map(({ id, worker }, at) => ({
    id: 'q' + id,
    kind: 'question',
    title: 'Keep this behavior?',
    task: id,
    worker,
    at,
  }))
  tasks.push({ ...assignment('verify'), status: 'waiting', deps: ['a'] })
  const workers = tasks.map(({ worker }) => ({ id: worker }))
  return { id: 'project', tasks, workers, issues, messages: [] }
}

const groupOf = (p) => decisionGroups([p])[0]
const reply = (group, scope) => groupAnswer(group, scope, ['qa', 'qb'], 'Keep it.')

test('a shared reply requires fresh review of direct and downstream evidence', () => {
  for (const [field, change] of Object.entries(changes)) {
    for (const id of ['a', 'verify']) {
      const p = project()
      const task = p.tasks.find((t) => t.id === id)
      task.evidence = evidence()
      const scope = answerScope(groupOf(p))
      assert.ok(scope)
      change(task)
      const current = groupOf(p)
      assert.equal(reply(current, scope), undefined, id + ' ' + field)
      assert.ok(reply(current, answerScope(current)), id + ' ' + field)
    }
  }
})

test('attaching evidence after review also invalidates the old displayed group', () => {
  const p = project()
  const displayed = groupOf(p)
  const scope = answerScope(displayed)
  assert.ok(reply(displayed, scope))
  p.tasks[0] = { ...p.tasks[0], evidence: null }
  assert.equal(answerScope(displayed), scope)
  p.tasks[0] = { ...p.tasks[0], evidence: { kind: 'github', text: 'Issue #4', edited: false } }
  assert.equal(answerScope(displayed), '')
  assert.equal(reply(groupOf(p), scope), undefined)
})
