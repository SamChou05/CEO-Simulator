import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { assignmentVersion, checkAssignmentVersion } from '../server/assignment-version.mjs'
import { answerScope, decisionGroups, groupAnswer } from '../src/attention/decisions.mjs'

const hash = (value) => createHash('sha256').update(value).digest('hex')
const source = {
  project: 'p',
  worker: 'author',
  item: 'reply-1',
  start: 0,
  end: 7,
  digest: hash(JSON.stringify('excerpt')),
}
const reply = () => ({ kind: 'reply', text: 'excerpt', edited: false, source: { ...source } })

function fixture() {
  const tasks = ['a', 'b', 'qa'].map((id) => ({ id, worker: id, title: id, status: 'blocked', deps: [] }))
  tasks[2].deps = ['a']
  tasks[2].status = 'waiting'
  const workers = tasks.map(({ worker }) => ({ id: worker }))
  const issues = tasks.slice(0, 2).map(({ id }, at) => ({
    id: 'q' + id,
    task: id,
    worker: id,
    kind: 'question',
    title: 'Go?',
    at,
  }))
  const project = { id: 'p', tasks, issues, workers, messages: [] }
  return { tasks, group: () => decisionGroups([project])[0] }
}

test('each reply source field affects cached edits and direct or downstream decision reviews', () => {
  const changes = {
    project: 'other',
    worker: 'fork',
    item: 'reply-2',
    start: 1,
    end: 8,
    digest: '7'.repeat(64),
  }
  for (const [field, value] of Object.entries(changes)) {
    for (const index of [0, 2]) {
      const { tasks, group } = fixture()
      const task = tasks[index]
      task.evidence = reply()
      const expectedAssignmentVersion = assignmentVersion(task)
      const scope = answerScope(group())
      const answer = (token) => groupAnswer(group(), token, ['qa', 'qb'], 'Yes')
      assert.ok(answer(scope))

      // Alter one field in place while keeping the displayed excerpt identical.
      task.evidence.source[field] = value
      assert.throws(() => checkAssignmentVersion(task, { expectedAssignmentVersion }), /changed/, field)
      assert.equal(assignmentVersion(task), assignmentVersion(structuredClone(task)), field)
      assert.equal(answer(scope), undefined, field)
      assert.ok(answer(answerScope(group())), field)
    }
  }
})

test('reply source key order does not invalidate an unchanged assignment or review', () => {
  const { tasks, group } = fixture()
  tasks[0].evidence = reply()
  const version = assignmentVersion(tasks[0])
  const scope = answerScope(group())
  tasks[0].evidence.source = Object.fromEntries(Object.entries(source).reverse())
  assert.equal(assignmentVersion(tasks[0]), version)
  assert.equal(answerScope(group()), scope)
})

test('non-reply evidence retains its prior assignment and decision signatures', () => {
  // Captured before adding reply provenance. Hash the long decision scope for comparison.
  const { tasks, group } = fixture()
  for (const [kind, version, scope] of [
    ['github', 'a49c17975b721d9dbc17640b12b14bc1', 'd9c3dd9ddd12614f05b578d4e993e3ca'],
    ['files', '644e2bb70d5110880f4f6b5d8158390e', '0c0855ec5abe923c7f16a467c6d20a92'],
    ['terminal', '8ae0a587deb78762989b53b162492761', '69cd9308385f955679a1c3b910d776da'],
  ]) {
    tasks[0].evidence = { kind, edited: false, text: 'excerpt' }
    assert.equal(assignmentVersion(tasks[0]), version, kind)
    assert.equal(hash(answerScope(group())).slice(0, 32), scope, kind)
  }
})
