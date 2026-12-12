// Run with node --test test/codex-omit-results.integration.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { activeMarker, providerGroup } from './helpers/context-groups.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'interrupted reassignment omits only the selected Codex report and preserves source IDs on replay',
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

    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((row) => row.id === key)
    const move = {
      id: key,
      key: id(),
      worker: 'Bea',
      expectedWorker: source.id,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === 'Bea').missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      moveNote: { attempt: reviewed.attempts[0].id, omitResults: ['ui'] },
    }
    assert.deepEqual(await Promise.all([act('reassign', move), act('reassign', move)]), [key, key])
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
    assert.deepEqual(done.attempts[1].moveNote, { ...move.moveNote, worker: 'Bea' })
    assert.equal(done.moveNote, undefined)
    assert.deepEqual(
      turns,
      saved.workers.slice(0, 2).map((w) => w.codex),
    )
    assert.equal(requests.length, 2)

    // Inspect the complete receiving request as well as both role-specific context groups.
    assert.doesNotMatch(JSON.stringify(requests[1]), /OMIT_UI_MARKER/)
    const { input } = requests[1]
    const { groups } = activeMarker(input)
    const parts = (role) =>
      input.filter((item) => item.role === role).flatMap((item) => item.content.map((part) => part.text))
    const body = providerGroup(parts('developer'), 'relayBody', groups.relayBody)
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
