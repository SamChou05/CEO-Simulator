// Run with node --test test/codex-omit-results.integration.mjs
import assert from 'node:assert/strict'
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
