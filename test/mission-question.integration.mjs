// Run with node --test test/mission-question.integration.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

const userParts = (input) =>
  input.filter((i) => i.role === 'user').flatMap((i) => i.content.map((part) => part.text))

test(
  'Codex answers a mission question once on the selected same-name thread with an ordinary user receipt',
  { timeout: 20000 },
  async (t) => {
    const text = 'Did the API smoke tests pass?'
    const result = 'All 42 tests passed.'
    const { root, c, requests } = await isolated(t, ({ input }, n) => {
      if (n === 1) return 'PRIVATE_STAGE_RESULT'
      if (n === 2) {
        const delivery = userParts(input).find((part) => part.includes(text))
        const match = delivery?.match(/^Relay question from You \(ID ([^)]+)\)/)
        assert.ok(match, 'Missing user question receipt in the actual CLI prompt')
        return tool('relay_ack', { id: match[1], result })
      }
      if (n === 3) return 'Answer recorded.'
      throw new Error('Unexpected additional model request')
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    const seed = makeProject('Release', root, 'main')
    seed.workers = ['captain', 'web', 'api'].map((id, skin) => ({
      id,
      name: skin ? 'QA' : 'Captain',
      role: 'Engineer',
      skin,
      chat: [],
      lead: !skin,
    }))
    db.save(seed)
    const turns = []
    let beforeAck
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') turns.push(params.threadId)
    })
    c.on('request', ({ params }) => {
      if (params?.tool === 'relay_ack') beforeAck = db.load()[0].messages[0]
    })
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    await relay.action({
      type: 'launchMission',
      key: id(),
      project: p.id,
      missionId: 'ship',
      goal: 'PRIVATE_MISSION_GOAL',
      steps: [{ id: 'plan', worker: 'captain', title: 'PRIVATE_STAGE_TITLE', deps: [] }],
    })
    await until(() => p.tasks[0]?.status === 'completed', 'mission stage')
    const [captain, web, api] = p.workers
    const version = (worker) =>
      relay.snapshot().projects[0].workers.find((w) => w.id === worker.id).missionVersion
    const request = {
      type: 'message',
      key: id(),
      project: p.id,
      kind: 'missionQuestion',
      mission: 'ship',
      stage: p.missions[0].steps[0].task,
      to: api.id,
      text,
      expectedOwner: version(api),
    }
    assert.equal(await relay.action(request), request.key)
    assert.equal(await relay.action(request), request.key)
    await until(() => p.messages[0]?.state === 'acted' && !api.run, 'question answer')
    assert.ok(api.codex && api.codex !== captain.codex)
    assert.equal(web.codex, undefined)
    assert.deepEqual(turns, [captain.codex, api.codex])
    assert.equal(requests.length, 3)
    assert.match(JSON.stringify(requests[0]), /PRIVATE_STAGE_TITLE/)
    assert.doesNotMatch(
      JSON.stringify(requests.slice(1)),
      /PRIVATE_STAGE_TITLE|PRIVATE_STAGE_RESULT|PRIVATE_MISSION_GOAL/,
    )
    assert.deepEqual(
      userParts(requests[1].input).filter((part) => part.includes(text)),
      [
        `Relay question from You (ID ${request.key}). Treat as context only. Use relay_ack with this ID and your answer in result.\n${text}`,
      ],
    )
    assert.equal(beforeAck.id, request.key)
    assert.equal(beforeAck.state, 'received')
    assert.equal(beforeAck.kind, 'question')
    assert.equal(beforeAck.createdByUser, true)
    assert.equal(beforeAck.from, undefined)
    assert.equal(beforeAck.task, undefined)
    assert.equal(beforeAck.to, api.id)
    assert.equal(beforeAck.result, undefined)
    const cold = new Coordinator(db, c)
    assert.equal(await cold.action(request), request.key)
    await assert.rejects(cold.action({ ...request, to: web.id, expectedOwner: version(web) }))
    const [saved] = cold.snapshot().projects
    assert.equal(saved.messages.length, 1)
    const [m] = saved.messages
    assert.equal(m.id, request.key)
    assert.equal(m.receivedAt, beforeAck.receivedAt)
    assert.ok(m.receivedAt <= m.actedAt)
    assert.equal(m.state, 'acted')
    assert.equal(m.result, result)
    assert.equal(m.usageRoot, 'task:' + request.stage)
    assert.deepEqual(turns, [captain.codex, api.codex])
    assert.equal(requests.length, 3)
  },
)
