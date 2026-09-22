// Run with node --test test/codex-omit-results.integration.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'interrupted reassignment keeps the selected Codex report private through edits and replay',
  { timeout: 20000 },
  async (t) => {
    const pending = Promise.withResolvers()
    const { root, c, requests } = await isolated(t, (_, n) => (n === 1 ? pending.promise : 'Verified.'))
    t.after(() => pending.resolve('Stopped'))
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Omissions', root, 'main')
    seed.workers = ['Ada', 'Bea', 'Cy'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
    const deps = ['api', 'ui', 'qa']
    const results = ['API_READY', 'OMIT_UI_MARKER', 'QA_READY']
    seed.tasks = deps.map((key, i) => ({
      id: key,
      title: 'Prepare ' + key,
      worker: 'Cy',
      deps: [],
      status: 'completed',
      result: results[i],
    }))
    db.save(seed)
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
    assert.match(JSON.stringify(requests[0].input), /OMIT_UI_MARKER/)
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
      moveNote: { attempt: reviewed.attempts[0].id, omitResults: ['ui'] },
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
    await brief('DISPATCH_GOAL', 2)
    await act('note', { id: decision, text: 'DISPATCH_RULE', expectedRevision: 1 })
    assert.equal(task.status, 'queued')
    assert.equal(requests.length, 1)
    await act('pause', { paused: false })
    await until(() => task.status === 'completed', 'recipient completion')
    assert.equal(await act('reassign', move), key)
    const [saved] = db.load()
    const done = saved.tasks.find((row) => row.id === key)
    assert.equal(saved.calls['action:' + move.key].result, key)
    assert.deepEqual(
      done.attempts.map((a) => [a.worker, a.status]),
      [
        ['Ada', 'interrupted'],
        ['Bea', 'completed'],
      ],
    )
    assert.equal(requests.length, 2)
    const wire = JSON.stringify(requests[1])
    assert.equal(wire.includes(results[1]), false, 'The restored prerequisite exposed its omitted report')
    assert.deepEqual(done.attempts[1].moveNote, {
      ...move.moveNote,
      worker: 'Bea',
      atMove,
      previewMatched: true,
    })
    assert.deepEqual(done.attempts[1].brief, { revision: 3, decisions: [{ id: decision, revision: 2 }] })
    assert.equal(done.moveNote, undefined)
    assert.deepEqual(
      turns,
      saved.workers.slice(0, 2).map((w) => w.codex),
    )
    assert.equal(requests.length, 2)

    // Inspect the complete receiving request as well as both role-specific context groups.
    assert.doesNotMatch(wire, /MOVE_GOAL|MOVE_RULE|atMove|briefHistory|previewMatched|expectedMoveBrief/)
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
    assert.match(users.at(-1), /1 prerequisite result omitted for this attempt only/)
    assert.deepEqual(JSON.parse(providerGroup(users, 'relayResults', groups.relayResults)), [
      { id: 'R1', source: 'result', text: results[0], truncated: false },
      { id: 'R3', source: 'result', text: results[2], truncated: false },
    ])
  },
)
