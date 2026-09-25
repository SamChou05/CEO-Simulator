import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { canOmitPendingResult, formatMoveNote, reviewedMoveNote } from '../server/move-note.mjs'
import { prerequisiteReports, wire } from '../server/prerequisite-reports.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

test('preview retains source numbers and reallocates the encoded budget to included rows only', () => {
  const deps = Array.from({ length: 24 }, (_, i) => ({
    id: 'dep-' + i,
    title: 'Task',
    status: 'completed',
    result: '<'.repeat(3400) + '🧪 ' + i,
  }))
  const ids = deps.map((dep) => dep.id)
  const full = prerequisiteReports(deps)
  for (const value of [ids[0], new Set(ids), { omitResults: ids }, null])
    assert.deepEqual(prerequisiteReports(deps, value), full)
  assert.deepEqual(prerequisiteReports(deps, ids), [])
  const half = prerequisiteReports(
    deps,
    ids.filter((_, i) => i % 2 === 0),
  )
  assert.ok(Buffer.byteLength(wire(half)) <= 192 * 1024)
  assert.equal(half.length, 12)
  half.forEach((r, i) => {
    assert.equal(r.id, 'R' + (i * 2 + 2))
    assert.ok(r.truncated && r.text.length > full[i * 2 + 1].text.length)
    assert.ok(deps[i * 2 + 1].result.endsWith(r.text))
  })
  assert.deepEqual(prerequisiteReports(deps, ids.slice(0, -1)), [
    { id: 'R24', source: 'result', text: deps.at(-1).result, truncated: false },
  ])
})

const deps = ['zeta', 'alpha', 'beta']
function fixture(t, status = 'failed', { codeDeps, cancelledChild, lose } = {}) {
  const cwd = temporaryRepository(t)
  const path = join(cwd, '.git', 'test.sqlite')
  const seed = makeProject('Guide', cwd, 'main')
  seed.paused = true
  seed.workers = ['A', 'B', 'C'].map((id) => ({ id, name: id, chat: [] }))
  seed.tasks = [
    {
      id: 'review',
      worker: 'A',
      title: 'Review',
      status,
      deps,
      attempts: [{ id: 'source', worker: 'A', status, startedAt: 1, endedAt: 2 }],
      codeDeps,
    },
    ...[...deps, 'other'].map((id) => ({
      id,
      worker: 'C',
      title: 'Title ' + id,
      status: 'completed',
      deps: [],
      result: 'RESULT_' + id,
    })),
  ]
  if (cancelledChild) Object.assign(seed.tasks[2], { parent: 'review', status: 'cancelled' })
  const starts = []
  let db
  t.after(() => db.close())
  const rpc = async (method, params) => {
    if (method === lose && method === 'thread/start') throw new Error('Disconnected')
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread: { id: params.threadId ?? 'thread', status: { type: 'idle' } } }
    if (method === 'thread/name/set') return {}
    if (method === 'turn/start') {
      starts.push(params)
      if (method === lose) throw new Error('Disconnected')
      return { turn: { id: 'turn-' + starts.length } }
    }
    if (method === 'thread/read') return { thread: { id: 'thread', cwd, status: { type: 'idle' } } }
    if (method === 'thread/turns/list')
      return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
    assert.equal(method, 'thread/items/list')
    const data = [
      { id: 'reply', type: 'agentMessage', phase: 'final_answer', text: 'Done reviewing.' },
      { id: 'input', type: 'userMessage', clientId: starts[0].clientUserMessageId, content: starts[0].input },
    ].map((item) => ({ item, turnId: 'turn-1' }))
    return { data, nextCursor: null }
  }
  const restart = () => {
    const initial = !db
    if (!initial) lose = undefined
    db?.close()
    db = new Store(path)
    if (initial) db.save(seed)
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true, rpc })
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
    })
    const [p] = c.projects
    const [task] = p.tasks
    const snapshot = () => c.snapshot().projects[0]
    const request = (omitResults, worker = 'B') => ({
      id: task.id,
      key: id(),
      worker,
      expectedOwner: snapshot().workers.find((w) => w.id === worker).missionVersion,
      expectedWorker: task.worker,
      expectedStatus: task.status,
      expectedTurnId: null,
      expectedAssignmentVersion: snapshot().tasks[0].assignmentVersion,
      ...(omitResults !== undefined && { moveNote: { attempt: 'source', omitResults } }),
    })
    const act = async (type, fields) => {
      const result = await c.action({ project: p.id, key: id(), type, ...fields })
      await flush()
      return result
    }
    client.emit('ready')
    return {
      db,
      p,
      task,
      request,
      edit: (deps) => act('editTask', { id: task.id, title: task.title, worker: task.worker, deps }),
      act,
      starts,
      restart,
      persist: () => c.persist(p),
      run: () => act('pause', { paused: false }),
    }
  }
  return restart()
}

test('only exact completed prerequisite IDs on a reviewed reassign may be omitted', async (t) => {
  const f = fixture(t)
  const req = f.request(['zeta'])
  const before = structuredClone(f.task)
  for (const invalid of [
    null,
    [],
    'zeta',
    [1],
    [null],
    [''],
    ['zeta', 'zeta'],
    ['other'],
    ['R1'],
    ['review'],
    [{ id: 'zeta', text: 'replacement' }],
  ])
    await assert.rejects(f.act('reassign', f.request(invalid)), /prerequisite results/)
  await assert.rejects(
    f.act('reassign', { ...req, moveNote: { ...req.moveNote, results: ['forged'] } }),
    /Unexpected/,
  )
  await assert.rejects(f.act('reassign', { ...f.request(), omitResults: ['zeta'] }), /prerequisite results/)
  await assert.rejects(f.act('editTask', { ...req, title: 'New title' }), /Unexpected/)
  await assert.rejects(f.act('resume', { id: f.task.id, moveNote: req.moveNote }), /continuation note/)
  const [task, dep, ...rest] = f.p.tasks
  const reject = (tasks, row = task, action = req) =>
    assert.throws(
      () => reviewedMoveNote({ ...f.p, tasks }, row, { type: 'reassign', ...action }),
      /prerequisite results/,
    )
  reject([task, ...rest])
  reject([...f.p.tasks, dep])
  reject(f.p.tasks, { ...task, deps: ['zeta', 'zeta'] })
  for (const status of ['blocked', 'cancelled', 'waiting', 'interrupted'])
    reject([task, { ...dep, status }, ...rest])
  for (const bad of ['a b', 'a\0b', '\ud800', 'a'.repeat(513)])
    reject([{ ...dep, id: bad }], { ...task, deps: [bad] }, f.request([bad]))
  assert.deepEqual(f.task, before)
  assert.equal(f.starts.length, 0)
})

test('future omissions use exact ordinary prerequisite IDs, never broaden completed-only choices', async (t) => {
  const f = fixture(t)
  const { task, p } = f
  const dep = p.tasks[1]
  const req = f.request()
  const moveNote = { attempt: 'source', omitPendingResults: [dep.id] }
  const action = { type: 'reassign', ...req, moveNote }
  const review = (project = p, target = task) => reviewedMoveNote(project, target, action)
  const before = structuredClone(task)
  for (const status of ['queued', 'working', 'waiting', 'blocked', 'failed', 'interrupted', 'completed']) {
    dep.status = status
    assert.equal(canOmitPendingResult(task, dep), true)
    assert.deepEqual(review().omitResults, [dep.id])
    if (status !== 'completed')
      assert.throws(
        () =>
          reviewedMoveNote(p, task, { ...action, moveNote: { attempt: 'source', omitResults: [dep.id] } }),
        /prerequisite results/,
      )
  }
  for (const change of [
    { status: 'cancelled' },
    { status: 'idle' },
    { status: 'unknown' },
    { planOnly: true },
    { proposal: {} },
    { parent: task.id },
    { parent: 42 },
    { worker: '' },
    { title: null },
  ]) {
    const row = { ...dep, ...change }
    assert.equal(canOmitPendingResult(task, row), false)
    assert.throws(() => review({ ...p, tasks: [task, row] }), /prerequisite results/)
  }
  for (const change of [
    { proposal: {} },
    { handoff: {} },
    { attempts: [{ ...task.attempts[0], planning: true }] },
    ...['check', 'handoff', 'result'].map((kind) => ({ evidence: { kind } })),
  ]) {
    const target = { ...task, ...change }
    assert.equal(canOmitPendingResult(target, dep), false)
    assert.throws(() => review({ ...p, tasks: [target, dep] }, target), /prerequisite results/)
  }
  for (const project of [
    { ...p, tasks: [task] },
    { ...p, tasks: [...p.tasks, dep] },
    { ...p, tasks: [...p.tasks, task] },
    { ...p, workers: p.workers.slice(0, 2) },
    { ...p, workers: [...p.workers, p.workers[2]] },
  ])
    assert.throws(() => review(project), /prerequisite results/)
  for (const omitPendingResults of [
    undefined,
    null,
    'zeta',
    [],
    [''],
    [null],
    [{ id: 'zeta' }],
    ['other'],
    ['R1'],
    ['review'],
    ['zeta', 'zeta'],
  ])
    await assert.rejects(
      f.act('reassign', { ...req, moveNote: { ...moveNote, omitPendingResults } }),
      /prerequisite results/,
    )
  await assert.rejects(
    f.act('reassign', { ...req, moveNote: { ...moveNote, omitResults: ['zeta'] } }),
    /prerequisite results/,
  )
  await assert.rejects(f.act('editTask', { ...req, title: 'Edited', moveNote }), /Unexpected/)
  assert.deepEqual(task, before)
  assert.equal(f.starts.length, 0)
})

test('pending and completed omissions merge once, preserving waits across restart and a completion race', async (t) => {
  let f = fixture(t, 'interrupted')
  f.p.tasks[1].status = 'failed'
  f.p.tasks[3].status = 'working'
  const req = f.request(['alpha'])
  req.moveNote.omitPendingResults = ['beta', 'zeta']
  // The developer chose beta before its final result arrived.
  f.p.tasks[3].status = 'completed'
  await f.act('reassign', req)
  f = f.restart()
  const saved = { attempt: 'source', worker: 'B', atMove: { revision: 1, decisions: [] }, omitResults: deps }
  assert.deepEqual(f.task.moveNote, saved)
  assert.equal(await f.act('reassign', req), f.task.id)
  await assert.rejects(
    f.act('reassign', { ...req, moveNote: { ...req.moveNote, omitPendingResults: ['zeta'] } }),
    /different action/,
  )
  await f.run()
  assert.equal(f.task.status, 'waiting')
  assert.equal(f.starts.length, 0)
  assert.deepEqual(f.task.deps, deps)
  await f.act('pause', { paused: true })
  Object.assign(f.p.tasks[1], { status: 'completed', result: 'PRIVATE_LATE_RESULT' })
  f.persist()
  await f.run()
  assert.equal(f.starts.length, 1)
  assert.equal(groupText(f.starts[0].additionalContext, 'relayResults'), '')
  assert.doesNotMatch(
    JSON.stringify(f.starts[0]),
    /PRIVATE_LATE_RESULT|RESULT_beta|RESULT_alpha|omitPendingResults/,
  )
  assert.equal(f.task.moveNote, undefined)
  assert.deepEqual(f.task.attempts.at(-1).moveNote, saved)
  f = f.restart()
  await f.act('resume', { id: f.task.id })
  assert.equal(f.starts.length, 2)
  assert.match(groupText(f.starts[1].additionalContext, 'relayResults'), /PRIVATE_LATE_RESULT/)
})

test('omitting a future excerpt alone cannot substitute for required code evidence', async (t) => {
  const f = fixture(t, 'failed', { codeDeps: ['zeta'] })
  const source = f.p.tasks[1]
  source.status = 'interrupted'
  await f.act('reassign', {
    ...f.request(),
    moveNote: { attempt: 'source', omitPendingResults: [source.id] },
  })
  // Complete the current project row after the queue write, without a verified turn.
  f.p.tasks[1].status = 'completed'
  f.persist()
  await f.run()
  assert.equal(f.task.status, 'waiting')
  assert.deepEqual(f.task.codeDeps, ['zeta'])
  assert.match(f.task.waitReason, /no completed turn evidence/)
  assert.deepEqual(f.task.moveNote.omitResults, ['zeta'])
  assert.equal(f.starts.length, 0)
})

test('omissions survive a queued restart and bind to one submission, with all scheduler facts retained', async (t) => {
  let f = fixture(t, 'interrupted')
  const req = f.request(['beta', 'zeta'])
  await f.act('reassign', req)
  f = f.restart()
  const note = {
    attempt: 'source',
    worker: 'B',
    omitResults: ['zeta', 'beta'],
    atMove: { revision: 1, decisions: [] },
  }
  assert.deepEqual(f.task.moveNote, note)
  assert.equal(await f.act('reassign', req), f.task.id)
  await assert.rejects(
    f.act('reassign', { ...req, moveNote: { ...req.moveNote, omitResults: ['alpha'] } }),
    /different action/,
  )
  assert.equal(f.starts.length, 0)
  await f.run()
  assert.equal(f.starts.length, 1)
  const [turn] = f.starts
  assert.equal(turn.input[0].text, 'Review\n\n2 prerequisite results omitted for this attempt only.')
  assert.doesNotMatch(JSON.stringify(turn), /RESULT_zeta|RESULT_beta|Title zeta|Title beta/)
  const body = groupText(turn.additionalContext)
  const sources = JSON.parse(body.split('Prerequisite sources: ')[1].split('\n')[0])
  assert.deepEqual(
    sources.map((row) => [row.id, row.task]),
    [
      ['R1', 'zeta'],
      ['R2', 'alpha'],
      ['R3', 'beta'],
    ],
  )
  assert.deepEqual(
    JSON.parse(groupText(turn.additionalContext, 'relayResults')),
    prerequisiteReports(f.p.tasks.slice(1, 4), note.omitResults),
  )
  assert.equal(f.task.moveNote, undefined)
  f = f.restart()
  assert.equal(f.task.status, 'interrupted')
  assert.deepEqual(f.task.attempts.at(-1).moveNote, note)
  await f.act('resume', { id: f.task.id })
  assert.equal(f.starts.length, 2)
  assert.doesNotMatch(f.starts[1].input[0].text, /omitted/)
  assert.deepEqual(
    JSON.parse(groupText(f.starts[1].additionalContext, 'relayResults')),
    prerequisiteReports(f.p.tasks.slice(1, 4)),
  )
})

for (const lose of ['thread/start', 'turn/start']) {
  test('loss of ' + lose + ' consumes omissions only after the dispatch write', async (t) => {
    let f = fixture(t, 'interrupted', { lose })
    await f.act('reassign', f.request(['zeta']))
    await f.run()
    f = f.restart()
    assert.equal(f.task.status, 'failed')
    assert.equal(!!f.task.moveNote, lose === 'thread/start')
    await f.act('resume', { id: f.task.id })
    assert.equal(f.starts.length, lose === 'thread/start' ? 1 : 2)
    assert.doesNotMatch(JSON.stringify(f.starts[0]), /RESULT_zeta/)
    if (f.starts.length === 2)
      assert.match(groupText(f.starts[1].additionalContext, 'relayResults'), /RESULT_zeta/)
  })
}

test('cancelled delegated work keeps its cancellation fact and title when neighboring results are omitted', async (t) => {
  const f = fixture(t, 'interrupted', { cancelledChild: true })
  await assert.rejects(f.act('reassign', f.request(['alpha'])), /prerequisite results/)
  await f.act('reassign', f.request(['zeta', 'beta']))
  await f.run()
  const entries = f.starts[0].additionalContext
  assert.match(groupText(entries), /Do not repeat cancelled work/)
  assert.deepEqual(JSON.parse(groupText(entries, 'relayResults')), [
    { id: 'R2', source: 'title', text: 'Title alpha', truncated: false },
  ])
  assert.doesNotMatch(JSON.stringify(entries), /RESULT_/)
})

test('omitting every result clears the active channel without clearing prerequisites', async (t) => {
  const f = fixture(t)
  const request = f.request(deps)
  request.moveNote.remaining = 'Check all links'
  await f.act('reassign', request)
  await f.run()
  const [turn] = f.starts
  assert.equal(turn.input[0].text, 'Review\n\n' + formatMoveNote(request.moveNote))
  assert.match(turn.input[0].text, /Check all links/)
  assert.deepEqual(f.task.deps, deps)
  assert.equal(groupText(turn.additionalContext, 'relayResults'), '')
  assert.match(groupText(turn.additionalContext), /Prerequisite sources/)
  assert.doesNotMatch(JSON.stringify(turn), /RESULT_/)
})

test('an omitted prerequisite remains a scheduling dependency if its completion is unavailable', async (t) => {
  const f = fixture(t)
  await f.act('reassign', f.request(['zeta']))
  const source = f.p.tasks.find((task) => task.id === 'zeta')
  source.status = 'failed'
  f.persist()
  await f.run()
  assert.equal(f.task.status, 'waiting')
  assert.deepEqual(f.task.deps, deps)
  assert.equal(f.starts.length, 0)
  await f.act('pause', { paused: true })
  source.status = 'completed'
  source.result = 'Updated result'
  f.persist()
  await f.run()
  assert.equal(f.starts.length, 1)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /Updated result/)
})

test('a missing code proof still blocks an omitted prerequisite before submission', async (t) => {
  const f = fixture(t, 'failed', { codeDeps: ['zeta'] })
  await f.act('reassign', f.request(['zeta']))
  await f.run()
  assert.deepEqual(f.task.codeDeps, ['zeta'])
  assert.equal(f.task.status, 'waiting')
  assert.match(f.task.waitReason, /no completed turn evidence/)
  assert.deepEqual(f.task.moveNote.omitResults, ['zeta'])
  assert.equal(f.starts.length, 0)
})

test('restored prerequisites stay private after restart and only active omissions reach the attempt', async (t) => {
  let f = fixture(t, 'interrupted')
  await f.act('reassign', f.request(deps))
  await f.edit([])
  f = f.restart()
  const pending = structuredClone(f.task.moveNote)
  await f.edit(['beta', 'other', 'zeta'])
  f = f.restart()
  const queued = structuredClone(f.task.moveNote)
  await f.run()
  assert.equal(f.starts.length, 1)
  const [turn] = f.starts
  const reports = JSON.parse(groupText(turn.additionalContext, 'relayResults'))
  assert.deepEqual(reports, [{ id: 'R2', source: 'result', text: 'RESULT_other', truncated: false }])
  assert.doesNotMatch(JSON.stringify(turn), /RESULT_(beta|zeta|alpha)/)
  assert.equal(turn.input[0].text, 'Review\n\n2 prerequisite results omitted for this attempt only.')
  assert.deepEqual(pending?.omitResults, deps)
  assert.deepEqual(queued, pending)
  assert.equal(f.task.moveNote, undefined)
  f = f.restart()
  assert.deepEqual(f.task.attempts.at(-1).moveNote, { ...pending, omitResults: ['beta', 'zeta'] })
})

test('a different recipient never inherits even a temporarily inactive omission', async (t) => {
  let f = fixture(t)
  await f.act('reassign', f.request(['alpha', 'beta']))
  await f.edit(['alpha'])
  await f.act('reassign', f.request(undefined, 'C'))
  f = f.restart()
  assert.equal(f.task.moveNote, undefined)
  await f.edit(['alpha', 'beta'])
  await f.run()
  const reports = JSON.parse(groupText(f.starts[0].additionalContext, 'relayResults'))
  assert.deepEqual(
    reports.map((r) => r.text),
    ['RESULT_alpha', 'RESULT_beta'],
  )
  assert.equal(f.task.attempts.at(-1).moveNote, undefined)
})

for (const content of [false, true]) {
  test(
    'inactive omissions are consumed at dispatch ' + (content ? 'with text and evidence' : 'without a note'),
    async (t) => {
      let f = fixture(t)
      const request = f.request(['alpha'])
      if (content) {
        Object.assign(f.task.attempts[0], {
          cwd: f.p.cwd,
          before: { branch: 'main', revision: 'b'.repeat(40), dirty: false },
        })
        request.moveNote.evidence = moveEvidenceOptions(f.task)
        assert.equal(request.moveNote.evidence.length, 1)
        request.moveNote.caution = 'Check the logs'
      }
      await f.act('reassign', request)
      const pending = structuredClone(f.task.moveNote)
      const { omitResults, ...remaining } = pending
      await f.edit(['beta'])
      f = f.restart()
      const queued = structuredClone(f.task.moveNote)
      await f.run()
      assert.equal(f.starts.length, 1)
      assert.equal(f.starts[0].input[0].text, content ? 'Review\n\n' + formatMoveNote(remaining) : 'Review')
      assert.match(groupText(f.starts[0].additionalContext, 'relayResults'), /RESULT_beta/)
      f = f.restart()
      assert.equal(f.task.moveNote, undefined)
      assert.deepEqual(f.task.attempts.at(-1).moveNote, content ? remaining : undefined)
      assert.deepEqual(queued, pending)
    },
  )
}

test('a failed dispatch write restores every pending omission, including removed prerequisites', async (t) => {
  let f = fixture(t)
  await f.act('reassign', f.request(['zeta', 'beta']))
  const pending = structuredClone(f.task.moveNote)
  await f.edit(['beta'])
  const save = f.db.save.bind(f.db)
  let staged
  t.mock.method(f.db, 'save', (draft, events) => {
    const attempt = draft.tasks[0].attempts.at(-1)
    if (attempt.moveNote) {
      staged = structuredClone(attempt.moveNote)
      throw new Error('Dispatch write failed')
    }
    return save(draft, events)
  })
  await f.run()
  assert.equal(f.starts.length, 0)
  assert.deepEqual(staged, { ...pending, omitResults: ['beta'] })
  f = f.restart()
  assert.equal(f.task.status, 'failed')
  assert.equal(f.task.attempts.at(-1).moveNote, undefined)
  const restored = structuredClone(f.task.moveNote)
  await f.edit(['beta', 'zeta'])
  await f.act('resume', { id: f.task.id })
  assert.equal(f.starts.length, 1)
  assert.deepEqual(restored, pending)
  assert.doesNotMatch(JSON.stringify(f.starts[0]), /RESULT_(beta|zeta)/)
  assert.deepEqual(f.task.attempts.at(-1).moveNote.omitResults, ['beta', 'zeta'])
  assert.equal(f.task.moveNote, undefined)
})

test('reconciliation checks the original prompt and exact selection even for a same-count substitution', async (t) => {
  let f = fixture(t)
  await f.act('reassign', f.request(['alpha']))
  await f.run()
  f = f.restart()
  const last = f.task.attempts.at(-1)
  const scope = {
    worker: 'B',
    task: f.task.id,
    attempt: last.id,
    turn: last.turn,
    expectedAssignmentVersion: f.request().expectedAssignmentVersion,
  }
  const preview = await f.act('reviewRecovery', scope)
  assert.ok(preview.eligible, preview.reason)
  last.moveNote.omitResults = ['beta']
  assert.equal((await f.act('reviewRecovery', scope)).eligible, false)
  await assert.rejects(f.act('recoverResult', { ...scope, review: preview.review }))
  last.moveNote.omitResults = ['alpha']
  const fresh = await f.act('reviewRecovery', scope)
  assert.ok(fresh.eligible, fresh.reason)
  await f.act('recoverResult', { ...scope, review: fresh.review })
  assert.equal(f.task.status, 'blocked')
  assert.equal(f.task.result, 'Done reviewing.')
  assert.equal(f.starts.length, 1)
})
