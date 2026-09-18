import assert from 'node:assert/strict'
import test from 'node:test'
import { assignmentInput } from '../server/revision-input.mjs'
import { makeProject } from '../server/store.mjs'
import { team, turnContext, turnEntries } from '../server/turn-context.mjs'
import { groupText } from './helpers/context-groups.mjs'

const roster = (body) => JSON.parse(body.split('Team and file ownership: ')[1].split('\n')[0])

function fixture() {
  const p = makeProject('API', '/fixture', 'main')
  const w = {
    id: 'worker',
    name: 'Ada',
    role: 'Engineer',
    lead: false,
    instructions: 'Keep examples runnable.',
    goal: { revision: 3, text: 'Improve compatibility' },
  }
  p.workers.push(w)
  function start(id, title) {
    w.run = { key: 'attempt-' + id, task: id }
    const task = {
      id,
      title,
      worker: w.id,
      status: 'working',
      files: '',
      deps: [],
      expected: 'Verified',
      attempts: [{ id: w.run.key, worker: w.id, status: 'working' }],
    }
    p.tasks.push(task)
    return task
  }
  return { p, w, start }
}

test('solo dispatch shares one body while input, marker and relay_team identify the current assignment', () => {
  const { p, w, start } = fixture()
  function dispatch(task, version = 0) {
    const instructions = turnContext(p, w, task, [])
    const wire = turnEntries(p, w, task, [], instructions, version)
    const body = groupText(wire, 'relayBody', version)
    const active = JSON.parse(wire.relayActive.value)
    assert.equal(active.task, task.id)
    assert.equal(active.attempt, task.attempts[0].id)
    assert.equal(active.worker, w.id)
    assert.equal(active.delegate, false)
    assert.deepEqual(active.goal, { revision: 3, state: 'active' })
    assert.equal(assignmentInput(task).text, task.title)
    assert.ok(body.includes(w.instructions) && body.includes(w.goal.text))
    const [{ assignments, ...identity }] = team(p)
    assert.deepEqual(assignments, [{ id: task.id, goal: task.title, status: 'working', files: '' }])
    assert.deepEqual(roster(body), [identity])
    return active.groups.relayBody
  }

  const first = start('one', 'Audit existing examples')
  const original = dispatch(first)
  first.status = 'completed'
  const next = start('two', 'Verify the fixes')
  assert.deepEqual(dispatch(next), original)
  assert.notDeepEqual(dispatch(next, 1), original)
  w.role = 'Reviewer'
  assert.notDeepEqual(dispatch(next), original)
})

test('the full roster returns when another owner or open task appears, including archived owners with work', () => {
  const { p, w, start } = fixture()
  const task = start('one', 'Audit')
  const sent = () => roster(turnContext(p, w, task, []))
  const solo = sent()
  const peer = { id: 'api', name: 'API', role: 'Reviewer', lead: false }
  p.workers.push(peer)
  assert.deepEqual(sent(), team(p))
  peer.archived = true
  assert.deepEqual(sent(), solo)
  const other = { id: 'two', title: 'Queued work', worker: w.id, status: 'queued', files: 'api.js' }
  p.tasks.push(other)
  assert.deepEqual(sent(), team(p))
  other.worker = peer.id
  assert.deepEqual(sent(), team(p))
  other.status = 'cancelled'
  assert.deepEqual(sent(), solo)
  other.parent = task.id
  assert.deepEqual(sent(), team(p))
  task.deps.push(other.id)
  assert.deepEqual(sent(), team(p))
})

test('special duties, peer delivery and ambiguous dispatches retain current ownership', () => {
  for (const fields of [
    { files: 'src/api.js' },
    { parent: 'lead-task' },
    { mission: 'release' },
    { delegationOrigin: { from: 'lead', to: 'worker' } },
    { review: true },
    { peer: true },
    { continuation: 'Continue' },
    { moveNote: { worker: 'worker' } },
    { moveCommit: { worker: 'worker' } },
    { allowOverlap: false },
    { requireCheck: true },
    { evidence: { kind: 'handoff' } },
    { delegation: { mode: 'off' } },
  ]) {
    const { p, w, start } = fixture()
    const task = Object.assign(start('one', 'Audit'), fields)
    assert.deepEqual(roster(turnContext(p, w, task, [])), team(p), JSON.stringify(fields))
  }
  const { p, w, start } = fixture()
  const task = start('one', 'Audit')
  const sent = (deferred = []) => roster(turnContext(p, w, task, deferred))
  assert.deepEqual(sent([{ id: 'later', to: w.id }]), team(p))
  w.run.delivery = 'reply'
  assert.deepEqual(sent(), team(p))
  delete w.run.delivery
  w.lead = true
  assert.deepEqual(sent(), team(p))
  task.planOnly = true
  assert.deepEqual(sent(), team(p, true))
  delete task.planOnly
  w.lead = false
  task.attempts.unshift({ id: 'prior', worker: 'other', status: 'failed' })
  assert.deepEqual(sent(), team(p))
  task.attempts.shift()
  w.run.task = 'other'
  assert.deepEqual(sent(), team(p))
  w.run.task = task.id
  w.run.key = 'different'
  assert.deepEqual(sent(), team(p))
})
