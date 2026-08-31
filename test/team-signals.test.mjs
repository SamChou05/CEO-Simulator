import test from 'node:test'
import assert from 'node:assert/strict'
import { teamSignals } from '../server/team-signals.mjs'
import { makeProject } from '../server/store.mjs'
import { usageGate } from '../server/usage/budget.mjs'

function fixture() {
  const p = makeProject('Work', '/repo', 'main')
  p.workers = ['Lead', 'QA', 'API'].map((name) => ({ id: name + '-id', name, chat: [{ text: 'PRIVATE' }] }))
  return p
}

test('roster observations distinguish the live turn, unanswered questions and pending gates without private records', () => {
  const p = fixture()
  p.paused = true
  p.workers[0].run = { turn: 'PRIVATE', task: 'design' }
  p.workers[1].queuePaused = true
  p.issues.push(
    { worker: 'Lead-id', title: 'PRIVATE', kind: 'permission' },
    { worker: 'API-id', closed: 'PRIVATE' },
  )
  const question = {
    kind: 'question',
    from: 'QA-id',
    to: 'API-id',
    text: 'PRIVATE',
    id: 'PRIVATE',
    state: 'sent',
  }
  p.messages.push(
    question,
    { ...question, state: 'acted' },
    { ...question, kind: 'message' },
    { ...question, dismissed: true },
    { ...question, from: undefined },
  )
  p.tasks.push(
    { id: 'design', worker: 'Lead-id', status: 'working' },
    { id: 'done', worker: 'API-id', status: 'completed' },
    {
      id: 'check',
      worker: 'QA-id',
      status: 'waiting',
      waitReason: 'PRIVATE',
      requireCheck: true,
      deps: ['design', 'done'],
      decisionRefs: [{ id: 'PRIVATE', revision: 1 }],
    },
  )
  const copy = structuredClone(p)
  const activity = teamSignals(p)
  assert.deepEqual(activity, {
    projectPaused: true,
    threads: [
      { thread: 'Lead', turn: 'active', openIssue: true },
      { thread: 'QA', queuePaused: true },
    ],
    questions: [{ from: 'QA', to: 'API', state: 'sent' }],
    gates: [{ task: 'check', pendingResults: ['design'], decisionReview: true, check: true, checkout: true }],
  })
  assert.deepEqual(p, copy)
  question.receivedAt = 100
  assert.deepEqual(teamSignals(p).questions, [
    { from: 'QA', to: 'API', state: 'received', retryPending: true },
  ])
  question.state = 'acted'
  p.issues[0].closed = 'Answered'
  p.tasks[0].status = 'completed'
  p.workers[0].run.stopIssue = true
  const next = teamSignals(p)
  assert.equal(next.questions.length, 0)
  assert.deepEqual(next.threads[0], { thread: 'Lead', turn: 'stopping' })
  assert.equal(next.gates[0].pendingResults, undefined)
})

test('the roster does not attribute a question to a namesake or closed worker', () => {
  const p = fixture()
  p.workers.push({ id: 'copy', name: 'qa' })
  p.messages.push({ from: 'QA-id', to: 'API-id', kind: 'question', state: 'received' })
  assert.deepEqual(teamSignals(p).questions, [])
  p.workers[3].archived = true
  assert.equal(teamSignals(p).questions.length, 1)
  p.workers[2].archived = true
  assert.deepEqual(teamSignals(p).questions, [])
})

test('only current scheduler denials appear, without an old reason after reprioritization', () => {
  const p = fixture()
  const t = { id: 'build', worker: 'QA-id', status: 'queued', deps: [] }
  p.tasks.push(t)
  p.usage = {
    limits: { turns: 1, concurrent: 0, peer: 0 },
    roots: { 'task:build': { turns: 1, total: 1, peer: 0 } },
    waits: {},
    workers: {},
  }
  usageGate(p, p.workers[1], t)
  assert.deepEqual(teamSignals(p).threads, [{ thread: 'QA', waitingFor: 'turns' }])
  p.tasks.unshift({ ...t, id: 'urgent' })
  assert.deepEqual(teamSignals(p).threads, [])
})

test('large rosters and prerequisite graphs are bounded, including cancelled child reports', () => {
  const p = fixture()
  const deps = Array.from({ length: 50 }, (_, i) => 'stage-' + i)
  p.tasks.push(
    ...deps.map((id) => ({ id, worker: 'QA-id', status: 'queued' })),
    { id: 'parent', worker: 'Lead-id', status: 'waiting', deps: [...deps, 'child'] },
    { id: 'child', parent: 'parent', worker: 'API-id', status: 'cancelled' },
  )
  for (let i = 0; i < 40; i++)
    p.messages.push({ from: 'Lead-id', to: 'API-id', kind: 'question', state: 'received' })
  const graph = teamSignals(p)
  assert.equal(graph.questions.length, 32)
  assert.equal(graph.truncated, true)
  assert.deepEqual(graph.gates, [{ task: 'parent', pendingResults: deps.slice(0, 8), moreResults: 42 }])
})
