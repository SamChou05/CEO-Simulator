import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { moveOutcomes, resumeOutcomes } from '../server/move-outcomes.mjs'
import { projectDefaults } from '../server/project-defaults.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

// Start at the saved review boundary. No repository or provider is needed.
function fixture(t, pending = false) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const project = makeProject('Guide', '/fixture', 'main')
  project.effortPolicy = 'medium'
  project.workerModel = 'shared'
  project.workers = ['A', 'B', 'C'].map((name) => ({
    id: name,
    name,
    role: 'Engineer',
    chat: [],
    accountId: name === 'B' ? 'studio' : 'default',
  }))
  const revision = 'b'.repeat(40)
  const task = {
    id: 'guide',
    title: 'Proofread guide',
    worker: 'A',
    status: 'interrupted',
    at: 1,
    deps: [],
    attempts: [
      {
        id: 'previous',
        turn: 'old',
        worker: 'A',
        cwd: project.cwd,
        startedAt: 2,
        endedAt: 5,
        status: 'interrupted',
        after: { revision, branch: 'main', dirty: false },
        unconfirmed: [{ kind: 'command', at: 3, event: 'started' }],
      },
    ],
  }
  if (pending) {
    const [{ kind, id, summary }] = moveEvidenceOptions(task)
    Object.assign(task, {
      worker: 'B',
      status: 'waiting',
      waitReason: 'Integrate the required commit and recheck this checkout.',
      moveCommit: {
        worker: 'B',
        attempt: 'previous',
        revision,
        base: 'a'.repeat(40),
        branch: 'docs',
        identity: 'd'.repeat(64),
        files: ['docs.md'],
        count: 1,
      },
      moveNote: {
        worker: 'B',
        attempt: 'previous',
        evidence: [{ kind, id, summary }],
        remaining: 'For B only',
      },
    })
  }
  project.tasks.push(task)
  db.save(project)
  const turns = []
  function account(accountId, model) {
    return Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      accountDefault: 'shared',
      models: ['shared', model].map((id) => ({ id, efforts: ['medium', 'high', 'xhigh'] })),
      async rpc(method, params) {
        if (method === 'thread/start') return { thread: { id: 'native', status: { type: 'idle' } } }
        if (method === 'thread/name/set' || method === 'turn/interrupt') return {}
        assert.equal(method, 'turn/start')
        turns.push({ ...params, accountId })
        if (this.lose) throw new Error('Lost acknowledgment')
        return { turn: { id: id() } }
      },
    })
  }
  const studio = account('studio', 'beta')
  const pool = new CodexPool([
    { id: 'default', name: 'Personal', client: account('default', 'alpha') },
    { id: 'studio', name: 'Studio', client: studio },
  ])
  const c = new Coordinator(db, pool, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async (_, w) => {
    if (!w.codex) w.codex = (await c.transport(w).rpc('thread/start', {})).thread.id
  }
  const view = () => c.snapshot().projects[0]
  async function act(type, fields) {
    await c.action({ type, key: id(), project: project.id, ...fields })
    await flush()
  }
  const limits = (fields) =>
    act('limits', { workerLimit: 0, expectedDefaults: projectDefaults(view()), ...fields })
  function review() {
    const p = view()
    const [current] = p.tasks
    const worker = pending ? 'C' : 'B'
    const expectedOwner = p.workers.find((w) => w.id === worker).missionVersion
    const evidence = pending ? [] : moveEvidenceOptions(current)
    const type = pending ? 'editTask' : 'reassign'
    return {
      key: id(),
      worker,
      id: current.id,
      expectedOwner,
      expectedWorker: current.worker,
      expectedStatus: current.status,
      expectedAssignmentVersion: current.assignmentVersion,
      expectedTurnId: null,
      ...(pending
        ? { title: current.title, removeMoveCommit: true }
        : { moveNote: { attempt: 'previous', evidence } }),
      reviewedOutcomes: moveOutcomes(p, current, worker, expectedOwner, type, evidence).review,
    }
  }
  return { c, act, limits, review, turns, studio, saved: () => db.load()[0].tasks[0] }
}

test('cross-account evidence and uncertain actions require renewed consent after model or effort changes', async (t) => {
  const { c, act, limits, review, turns, studio, saved } = fixture(t)
  const first = review()
  await limits({ workerModel: 'beta' })
  await assert.rejects(act('reassign', first), /destination agent changed/)
  const second = review()
  assert.notEqual(first.expectedOwner, second.expectedOwner)
  await assert.rejects(
    act('reassign', { ...second, reviewedOutcomes: first.reviewedOutcomes }),
    /unconfirmed actions/,
  )
  await limits({ effortPolicy: 'high' })
  await assert.rejects(act('reassign', second), /destination agent changed/)
  const final = review()
  await assert.rejects(
    act('reassign', { ...final, reviewedOutcomes: second.reviewedOutcomes }),
    /unconfirmed actions/,
  )
  assert.equal(saved().worker, 'A')
  assert.equal(turns.length, 0)
  studio.lose = true
  await act('reassign', final)
  assert.equal(saved().status, 'failed')
  assert.equal(saved().worker, 'B')
  assert.equal(turns.length, 1)
  assert.equal(turns[0].accountId, 'studio')
  assert.equal(turns[0].model, 'beta')
  assert.equal(turns[0].effort, 'high')
  assert.ok(turns[0].input[0].text.includes(final.moveNote.evidence[0].summary))
  studio.lose = false
  await limits({ workerModel: 'shared' })
  await act('reassign', final)
  assert.equal(turns.length, 1)
  // Consent to transfer the original work cannot authorize a retry after
  // the destination loses its start acknowledgement.
  const [project] = c.snapshot().projects
  const [task] = project.tasks
  const retry = {
    id: task.id,
    expectedAssignmentVersion: task.assignmentVersion,
    expectedAttemptId: task.attempts.at(-1).id,
  }
  await assert.rejects(
    act('resume', { ...retry, reviewedOutcomes: final.reviewedOutcomes }),
    /unconfirmed actions/,
  )
  assert.equal(turns.length, 1)
  await act('resume', { ...retry, reviewedOutcomes: resumeOutcomes(project, task).review })
  assert.equal(turns.length, 2)
  assert.equal(turns[1].accountId, 'studio')
  assert.equal(turns[1].model, 'shared')
  assert.equal(turns[1].input[0].text, 'Proofread guide')
})

test('stale release of a pending commit cannot move its evidence or dispatch to the wrong account', async (t) => {
  const { act, limits, review, turns, saved } = fixture(t, true)
  const first = review()
  const before = saved()
  await limits({ workerModel: 'alpha', effortPolicy: 'high' })
  await assert.rejects(act('editTask', first), /destination agent changed/)
  const next = review()
  await assert.rejects(
    act('editTask', { ...next, reviewedOutcomes: first.reviewedOutcomes }),
    /unconfirmed actions/,
  )
  await assert.rejects(act('editTask', { ...next, removeMoveCommit: undefined }), /required commit/)
  assert.deepEqual(saved(), before)
  assert.equal(turns.length, 0)
  await act('editTask', next)
  await act('editTask', next)
  const after = saved()
  assert.equal(after.worker, 'C')
  assert.equal(after.moveCommit, undefined)
  assert.equal(after.moveNote, undefined)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].accountId, 'default')
  assert.equal(turns[0].clientUserMessageId, after.attempts.at(-1).id)
  assert.equal(after.attempts.at(-1).worker, 'C')
  assert.equal(turns[0].model, 'alpha')
  assert.equal(turns[0].effort, 'high')
  assert.equal(turns[0].input[0].text, 'Proofread guide')
  assert.doesNotMatch(JSON.stringify(turns), /For B only|Attempt 1 finish/)
})

test('a role policy change before interruption is confirmed leaves the assignment on the original account', async (t) => {
  const { c, act, limits, turns } = fixture(t)
  await act('task', { worker: 'A', title: 'Active work' })
  const [p] = c.projects
  const [a] = p.workers
  const [view] = c.snapshot().projects
  const active = view.tasks.find((task) => task.id === a.run.task)
  await act('reassign', {
    id: active.id,
    worker: 'B',
    expectedWorker: 'A',
    expectedStatus: 'working',
    expectedTurnId: a.run.turn,
    expectedOwner: view.workers[1].missionVersion,
    expectedAssignmentVersion: active.assignmentVersion,
  })
  await limits({ workerModel: 'beta' })
  await c.finish(p, a, { id: a.run.turn, status: 'interrupted' })
  await flush()
  const result = c.snapshot().projects[0]
  assert.match(result.issues.find((i) => i.task === active.id).reason, /destination agent changed/)
  assert.equal(result.tasks.find((task) => task.id === active.id).worker, 'A')
  assert.deepEqual(
    turns.map((turn) => turn.accountId),
    ['default'],
  )
})

test('after a committed move, a newly incompatible policy holds dispatch and keeps the selected evidence', async (t) => {
  const { c, act, limits, review, turns, saved } = fixture(t)
  const observed = Promise.withResolvers()
  c.observeCheckout = () => observed.promise
  const request = review()
  await act('reassign', request)
  assert.equal(saved().worker, 'B')
  assert.ok(c.projects[0].workers[1].run)
  await limits({ workerModel: 'alpha' })
  observed.resolve({ branch: 'main', dirty: false })
  await flush()
  assert.equal(turns.length, 0)
  assert.equal(saved().status, 'queued')
  assert.equal(saved().moveNote.worker, 'B')
  assert.equal(saved().attempts.length, 1)
  await limits({ workerModel: 'beta', effortPolicy: 'high' })
  await act('reassign', request)
  assert.equal(turns.length, 1)
  assert.equal(turns[0].accountId, 'studio')
  assert.equal(turns[0].model, 'beta')
  assert.equal(turns[0].effort, 'high')
  assert.ok(turns[0].input[0].text.includes(request.moveNote.evidence[0].summary))
})
