import test from 'node:test'
import assert from 'node:assert/strict'
import { teamSignals } from '../server/team-signals.mjs'
import { makeProject } from '../server/store.mjs'

function fixture() {
  const p = makeProject('Work', '/repo', 'main')
  p.workers = ['Lead', 'QA', 'API'].map((name) => ({ id: name + '-id', name }))
  return p
}

const question = (overrides = {}) => ({
  kind: 'question',
  from: 'QA-id',
  to: 'API-id',
  state: 'received',
  ...overrides,
})

test('relay_team includes only a verified originating assignment', () => {
  const p = fixture()
  p.tasks.push({ id: 'waiting', worker: 'QA-id', status: 'waiting' })
  p.messages.push(question({ task: 'waiting' }))
  assert.deepEqual(teamSignals(p).questions, [{ from: 'QA', to: 'API', state: 'received', task: 'waiting' }])
})

test('question assignment metadata omits unsafe, stale, and user-authored links', () => {
  const p = fixture()
  const run = { id: 'new', worker: 'QA-id' }
  const current = { id: 'working', worker: 'QA-id', status: 'working', attempts: [run] }
  const linked = { task: current.id, senderAttempt: run.id }
  const received = { from: 'QA', to: 'API', state: 'received' }
  for (const [scenario, fields, override] of [
    ['valid', {}, {}],
    ['stale attempt', {}, { senderAttempt: 'old' }],
    ['invalid matching ID', { attempts: [{ ...run, id: ' ' }] }, { senderAttempt: ' ' }],
    ['duplicate attempt', { attempts: [run, run] }, {}],
    ['wrong attempt owner', { attempts: [{ ...run, worker: 'API-id' }] }, {}],
    ['unknown status', { status: 'mystery' }, {}],
    ['finished task', { status: 'completed' }, {}],
    ['cancelled task', { status: 'cancelled' }, {}],
    ['reassigned', { worker: 'Lead-id' }, {}],
    ['duplicate task', {}, {}],
    ['missing task', {}, { task: 'missing' }],
    ['invalid task ID', { id: 'bad\nvalue' }, { task: 'bad\nvalue' }],
    ['user-authored', {}, { createdByUser: true }],
    ['legacy working', {}, { senderAttempt: undefined }],
    ['legacy user-authored', { status: 'waiting' }, { senderAttempt: undefined, createdByUser: true }],
  ]) {
    p.tasks = [{ ...current, ...fields }]
    if (scenario === 'duplicate task') p.tasks.push({ ...current })
    p.messages = [question({ ...linked, ...override, text: 'private message' })]
    assert.deepEqual(
      teamSignals(p).questions,
      [
        {
          ...received,
          ...(scenario === 'valid' && { task: current.id }),
          ...(override.createdByUser && { createdByUser: true }),
        },
      ],
      scenario,
    )
  }
})
