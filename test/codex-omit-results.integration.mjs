// Run with node --test test/codex-omit-results.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

for (const [name, guard, omit] of [
  ['interrupted reassignment keeps the selected Codex report private through edits and replay', false, true],
  ['guidance hold alone waits for a current review without adding a continuation note', true, false],
  ['guidance hold preserves the selected omission across drift, edits and confirmation replay', true, true],
]) {
  test(name, { timeout: 20000 }, async (t) => {
    const pending = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, (_, n) => (n === 1 ? pending.promise : 'Verified.'))
    t.after(() => pending.resolve('Stopped'))
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Omissions', root, 'main')
    seed.workers = ['Ada', 'Bea', 'Cy'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
    const deps = ['api', 'ui', 'qa']
    const results = ['API_READY', omit ? 'OMIT_UI_MARKER' : 'UI_READY', 'QA_READY']
    seed.tasks = deps.map((key, i) => ({
      id: key,
      title: 'Prepare ' + key,
      worker: 'Cy',
      deps: [],
      status: 'completed',
      result: results[i],
    }))
    db.save(seed)
    const rpc = t.mock.method(c, 'rpc')
    const starts = () => rpc.mock.calls.filter((call) => call.arguments[0] === 'turn/start').length
    const turns = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
    })
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const key = await act('task', { worker: 'Ada', title: 'Verify reports', deps })
    const task = p.tasks.find((row) => row.id === key)
    const [source] = p.workers
    await until(() => requests.length === 1 && source.run?.turn, 'first Codex turn')
    assert.ok(JSON.stringify(requests[0].input).includes(results[1]))
    await act('interrupt', { worker: source.id, expectedTurnId: source.run.turn })
    await until(() => task.status === 'interrupted' && !source.run, 'confirmed interruption')
    pending.resolve('Stopped')

    // Hold the real recipient turn so shared guidance can change after the move.
    await act('pause', { paused: true })
    const brief = (goals, expectedRevision) =>
      act('brief', { goals, constraints: '', conventions: '', expectedRevision })
    const decision = 'private-decision-id'
    await brief('MOVE_GOAL', 1)
    await act('note', { key: decision, text: 'MOVE_RULE', decision: true })
    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((row) => row.id === key)
    const atMove = { revision: 2, decisions: [{ id: decision, revision: 1 }] }
    const move = {
      id: key,
      key: id(),
      worker: 'Bea',
      expectedWorker: source.id,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === 'Bea').missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      expectedMoveBrief: atMove,
      moveNote: {
        attempt: reviewed.attempts[0].id,
        ...(omit && { omitResults: ['ui'] }),
        ...(guard && { holdForBrief: true }),
      },
    }
    assert.deepEqual(await Promise.all([act('reassign', move), act('reassign', move)]), [key, key])
    assert.deepEqual(task.moveNote.atMove, atMove)
    // A user can uncheck a prerequisite in Edit, then restore it while
    // still queued. This must not restore consent to share its report.
    const edit = (deps) => act('editTask', { id: key, title: task.title, worker: 'Bea', deps })
    await edit(['api', 'qa'])
    assert.deepEqual(task.deps, ['api', 'qa'])
    await edit(deps)
    assert.deepEqual(task.deps, deps)
    await brief(guard ? 'STALE_GOAL' : 'DISPATCH_GOAL', 2)
    await act('note', { id: decision, text: guard ? 'STALE_RULE' : 'DISPATCH_RULE', expectedRevision: 1 })
    assert.equal(requests.length, 1)
    if (!guard) assert.equal(task.status, 'queued')
    await act('pause', { paused: false })

    const latest = { revision: guard ? 4 : 3, decisions: [{ id: decision, revision: guard ? 3 : 2 }] }
    const issueId = 'move-brief:' + key
    let confirmation, accepted
    if (guard) {
      const review = (receipt) => {
        const current = relay.snapshot().projects[0]
        const held = current.tasks.find((row) => row.id === key)
        assert.equal(current.paused, false)
        assert.ok(!p.workers.find((w) => w.id === 'Bea').run)
        const issues = current.issues.filter((issue) => issue.id === issueId)
        assert.equal(issues.length, 1)
        assert.equal(issues[0].kind, 'decision change')
        assert.equal(issues[0].worker, 'Bea')
        assert.equal(issues[0].task, key)
        assert.ok(['queued', 'waiting'].includes(held.status))
        assert.equal(held.attempts.length, 1)
        assert.deepEqual(task.moveNote.atMove, atMove)
        assert.equal(task.moveNote.confirmedBrief, undefined)
        assert.equal(starts(), 1)
        assert.equal(requests.length, 1)
        return {
          key: id(),
          task: key,
          worker: 'Bea',
          expectedAssignmentVersion: held.assignmentVersion,
          expectedOwner: current.workers.find((w) => w.id === 'Bea').missionVersion,
          brief: receipt,
        }
      }
      // The project is running. Another edit races the open confirmation.
      const stale = review({ revision: 3, decisions: [{ id: decision, revision: 2 }] })
      await brief('DISPATCH_GOAL', 3)
      await act('note', { id: decision, text: 'DISPATCH_RULE', expectedRevision: 2 })
      await assert.rejects(act('confirmMoveBrief', stale))
      assert.ok(!db.load()[0].calls['action:' + stale.key])
      confirmation = review(latest)
      const confirm = () => act('confirmMoveBrief', confirmation)
      const [first, duplicate] = await Promise.all([confirm(), confirm()])
      assert.deepEqual(duplicate, first)
      accepted = first
      await assert.rejects(act('confirmMoveBrief', { ...confirmation, brief: stale.brief }))
    }
    await until(() => task.status === 'completed', 'recipient completion')
    if (guard) {
      assert.deepEqual(await act('confirmMoveBrief', confirmation), accepted)
      assert.ok(!relay.snapshot().projects[0].issues.some((i) => i.id === issueId))
    }
    assert.equal(await act('reassign', move), key)
    const [saved] = db.load()
    const done = saved.tasks.find((row) => row.id === key)
    assert.equal(saved.calls['action:' + move.key].result, key)
    if (guard) assert.deepEqual(saved.calls['action:' + confirmation.key].result, accepted)
    assert.equal(starts(), 2)
    assert.deepEqual(
      done.attempts.map((a) => [a.worker, a.status]),
      [
        ['Ada', 'interrupted'],
        ['Bea', 'completed'],
      ],
    )
    assert.equal(requests.length, 2)
    const wire = JSON.stringify(requests[1])
    if (omit)
      assert.equal(wire.includes(results[1]), false, 'The restored prerequisite exposed its omitted report')
    assert.deepEqual(done.attempts[1].moveNote, {
      ...move.moveNote,
      worker: 'Bea',
      atMove,
      previewMatched: true,
      ...(guard && { confirmedBrief: latest }),
    })
    assert.deepEqual(done.attempts[1].brief, latest)
    assert.equal(done.moveNote, undefined)
    assert.deepEqual(
      turns,
      saved.workers.slice(0, 2).map((w) => w.codex),
    )
    // Inspect the complete receiving request as well as both role-specific context groups.
    assert.doesNotMatch(wire, /MOVE_GOAL|MOVE_RULE|atMove|briefHistory|previewMatched|expectedMoveBrief/)
    assert.doesNotMatch(
      wire,
      /STALE_GOAL|STALE_RULE|holdForBrief|confirmedBrief|omitResults|move-brief:|confirmMoveBrief|expectedOwner|expectedAssignmentVersion/,
    )
    for (const action of guard ? [move, confirmation] : [move]) {
      for (const value of [action.key, action.expectedOwner, action.expectedAssignmentVersion])
        assert.ok(!wire.includes(value))
    }
    assert.ok(!wire.includes(decision))
    assert.ok(!wire.includes(move.moveNote.attempt))
    const { input } = requests[1]
    const { groups } = activeMarker(input)
    const parts = (role) =>
      input.filter((item) => item.role === role).flatMap((item) => item.content.map((part) => part.text))
    const body = providerGroup(parts('developer'), 'relayBody', groups.relayBody)
    assert.deepEqual(JSON.parse(body.split('Shared brief: ')[1].split('\n')[0]), {
      goals: 'DISPATCH_GOAL',
      constraints: '',
      conventions: '',
      decisions: ['DISPATCH_RULE'],
    })
    const sources = JSON.parse(body.split('Prerequisite sources: ')[1].split('\n')[0])
    assert.deepEqual(
      sources.map((s) => [s.id, s.task]),
      [
        ['R1', 'api'],
        ['R2', 'ui'],
        ['R3', 'qa'],
      ],
    )
    const users = parts('user')
    if (omit) assert.match(users.at(-1), /1 prerequisite result omitted for this attempt only/)
    else assert.equal(users.at(-1), task.title)
    assert.deepEqual(JSON.parse(providerGroup(users, 'relayResults', groups.relayResults)), [
      { id: 'R1', source: 'result', text: results[0], truncated: false },
      ...(!omit ? [{ id: 'R2', source: 'result', text: results[1], truncated: false }] : []),
      { id: 'R3', source: 'result', text: results[2], truncated: false },
    ])
  })
}

test(
  'a report completed after restart stays out of the reviewed recipient turn',
  { timeout: 20000 },
  async (t) => {
    const { root, c, requests } = await isolated(t, (_, n) => (n === 1 ? 'LATE_PRIVATE_UI' : 'Verified.'))
    const file = join(root, 'relay.sqlite')
    let db = new Store(file)
    t.after(() => db.db.isOpen && db.close())
    const seed = makeProject('Future reports', root, 'main')
    seed.paused = true
    seed.workers = ['Ada', 'Bea', 'Cy'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
    const deps = ['api', 'ui', 'qa', 'docs']
    const completed = { api: 'API_READY', qa: 'PRIVATE_QA', docs: 'DOCS_READY' }
    seed.tasks = [
      {
        id: 'verify',
        title: 'Verify reports',
        worker: 'Ada',
        status: 'failed',
        deps,
        attempts: [{ id: 'original', worker: 'Ada', status: 'failed', startedAt: 1, endedAt: 2 }],
      },
      ...deps.map((key) => ({
        id: key,
        title: 'Prepare ' + key,
        worker: 'Cy',
        deps: [],
        ...(key === 'ui'
          ? { status: 'queued', review: true }
          : { status: 'completed', result: completed[key] }),
      })),
    ]
    db.save(seed)
    let relay = new Coordinator(db, c)
    const act = (type, data) => relay.action({ type, key: id(), project: seed.id, ...data })
    const view = relay.snapshot().projects[0]
    const move = {
      key: id(),
      id: 'verify',
      worker: 'Bea',
      expectedWorker: 'Ada',
      expectedStatus: 'failed',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === 'Bea').missionVersion,
      expectedAssignmentVersion: view.tasks.find((row) => row.id === 'verify').assignmentVersion,
      moveNote: { attempt: 'original', omitResults: ['qa'], omitPendingResults: ['ui'] },
    }
    await act('reassign', move)
    const edit = (deps) => act('editTask', { id: 'verify', worker: 'Bea', title: 'Verify reports', deps })
    await edit(['api', 'qa', 'docs'])
    assert.equal(requests.length, 0)

    // Start a new Coordinator and CLI with only the durable, paused assignment.
    const offline = once(c, 'offline')
    c.close()
    await offline
    for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
    db.close()
    db = new Store(file)
    await c.connect()
    relay = new Coordinator(db, c)
    const [p] = relay.projects
    const task = p.tasks.find((row) => row.id === 'verify')
    const late = p.tasks.find((row) => row.id === 'ui')
    assert.deepEqual(task.moveNote.omitResults, ['ui', 'qa'])
    assert.ok(!Object.hasOwn(task.moveNote, 'omitPendingResults'))
    assert.deepEqual(task.deps, ['api', 'qa', 'docs'])
    assert.equal(await act('reassign', move), 'verify')
    await edit(deps)
    assert.equal(task.status, 'waiting')
    const rpc = t.mock.method(c, 'rpc')
    await act('pause', { paused: false })
    await until(() => late.status === 'blocked', 'late source review')
    assert.equal(late.result, 'LATE_PRIVATE_UI')
    assert.equal(task.status, 'waiting')
    assert.equal(requests.length, 1)
    const review = p.issues.find((i) => i.kind === 'review' && i.task === late.id && !i.closed)
    await act('resolve', { id: review.id, answer: 'Accept result' })
    await until(() => task.status === 'completed', 'recipient completion')
    assert.equal(await act('reassign', move), 'verify')
    assert.deepEqual(task.deps, deps)
    assert.equal(task.moveNote, undefined)
    const received = task.attempts.filter((a) => a.worker === 'Bea')
    assert.equal(received.length, 1)
    assert.deepEqual(received[0].moveNote.omitResults, ['ui', 'qa'])
    assert.ok(!Object.hasOwn(received[0].moveNote, 'omitPendingResults'))
    const thread = (name) => p.workers.find((w) => w.id === name).codex
    assert.deepEqual(
      rpc.mock.calls
        .filter((call) => call.arguments[0] === 'turn/start')
        .map((call) => call.arguments[1].threadId),
      [thread('Cy'), thread('Bea')],
    )
    assert.equal(requests.length, 2)
    assert.doesNotMatch(
      JSON.stringify(requests[1]),
      /LATE_PRIVATE_UI|PRIVATE_QA|omitPendingResults|omitResults/,
    )
    const { input } = requests[1]
    const { groups } = activeMarker(input)
    const parts = (role) =>
      input.filter((item) => item.role === role).flatMap((item) => item.content.map((part) => part.text))
    const body = providerGroup(parts('developer'), 'relayBody', groups.relayBody)
    const sources = JSON.parse(body.split('Prerequisite sources: ')[1].split('\n')[0])
    assert.deepEqual(
      sources.map((s) => [s.id, s.task, s.status]),
      deps.map((key, i) => ['R' + (i + 1), key, 'completed']),
    )
    const users = parts('user')
    assert.match(users.at(-1), /2 prerequisite results omitted for this attempt only/)
    assert.deepEqual(JSON.parse(providerGroup(users, 'relayResults', groups.relayResults)), [
      { id: 'R1', source: 'result', text: 'API_READY', truncated: false },
      { id: 'R4', source: 'result', text: 'DOCS_READY', truncated: false },
    ])
  },
)

test(
  'confirmed input report receipts match the selected CLI excerpts and restore all on Resume',
  { timeout: 20000 },
  async (t) => {
    const reports = ['API_READY', 'OMITTED_UI', 'q'.repeat(3500) + 'QA_READY']
    const pending = [Promise.withResolvers(), Promise.withResolvers()]
    const { root, c, requests } = await isolated(
      t,
      (_, n) => reports[n - 1] ?? pending[n - 4]?.promise ?? 'Verified.',
    )
    t.after(() => pending.forEach((gate) => gate.resolve('Stopped')))
    const db = new Store(join(root, 'relay.sqlite'))
    t.after(() => db.close())
    const seed = makeProject('Report receipts', root, 'main')
    seed.workers = ['Ada', 'Bea', 'Cy'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
    db.save(seed)
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, data) => relay.action({ type, key: id(), project: p.id, ...data })
    const task = (key) => p.tasks.find((row) => row.id === key)
    // Each prerequisite has a real confirmed native turn and a distinct Relay attempt.
    const deps = ['api', 'ui', 'qa']
    for (const [index, key] of deps.entries()) {
      await act('task', { key, worker: 'Cy', title: 'Prepare ' + key })
      await until(() => task(key)?.status === 'completed', key)
      assert.equal(task(key).result, reports[index])
    }
    const key = await act('task', { worker: 'Ada', title: 'Verify reports', deps })
    async function interrupt(index) {
      const w = p.workers[index]
      await until(() => requests.length === 4 + index && w.run?.turn, 'confirmed start on ' + w.name)
      await act('interrupt', { worker: w.id, expectedTurnId: w.run.turn })
      await until(() => task(key).status === 'interrupted' && !w.run, 'interrupted ' + w.name)
      pending[index].resolve('Stopped')
    }
    await interrupt(0)
    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((row) => row.id === key)
    await act('reassign', {
      id: key,
      worker: 'Bea',
      expectedWorker: 'Ada',
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === 'Bea').missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      moveNote: { attempt: reviewed.attempts[0].id, omitResults: ['ui'] },
    })
    await interrupt(1)
    await act('resume', { id: key })
    await until(() => task(key).status === 'completed', 'recipient resume')

    const [saved] = db.load()
    const { attempts } = saved.tasks.find((row) => row.id === key)
    assert.equal(requests.length, 6)
    assert.deepEqual(
      attempts.map((a) => a.worker),
      ['Ada', 'Bea', 'Bea'],
    )
    assert.doesNotMatch(JSON.stringify(requests[4]), /OMITTED_UI/)
    assert.doesNotMatch(JSON.stringify(requests), /inputReports|delegatedReports|omitResults/)
    const receiving = requests.slice(3)
    const wire = JSON.stringify(receiving)
    const sources = deps.map((id) => {
      const source = saved.tasks.find((row) => row.id === id)
      const [run] = source.attempts
      assert.ok(run.turn && run.status === 'completed')
      assert.equal(run.inputReports, undefined)
      assert.ok(!wire.includes(run.turn))
      return { task: id, worker: source.worker, attempt: run.id }
    })
    const expected = attempts.map((attempt, i) => {
      const { input } = receiving[i]
      // Resume can retain the prior interrupted turn. Select only the latest group.
      const marker = input.findLastIndex(
        (item) =>
          item.role === 'developer' && item.content.some((part) => part.text.startsWith('<relayActive>')),
      )
      const active = activeMarker(input.slice(marker))
      assert.equal(active.attempt, attempt.id)
      const group = active.groups.relayResults
      const parts = input
        .filter((item) => item.role === 'user')
        .flatMap((item) => item.content.map((part) => part.text))
        .filter((text) => text.startsWith('<external_' + group.id + 'p'))
      const rows = JSON.parse(providerGroup(parts, 'relayResults', group))
      const selected = i === 1 ? [0, 2] : [0, 1, 2]
      assert.deepEqual(
        rows,
        selected.map((n) => ({
          id: 'R' + (n + 1),
          source: 'result',
          text: reports[n].slice(-3500),
          truncated: n === 2,
        })),
      )
      return rows.map(({ id, truncated }, index) => ({ id, ...sources[selected[index]], truncated }))
    })
    const published = relay.snapshot().projects[0].tasks.find((row) => row.id === key)
    for (const history of [attempts, published.attempts]) {
      assert.deepEqual(
        history.map((a) => a.inputReports),
        expected,
      )
    }
  },
)
