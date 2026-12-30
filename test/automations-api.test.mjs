import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { relayServer } from './helpers/relay-server.mjs'

test('one review accepts one approval across concurrent windows, retries and process restarts', async (t) => {
  const relay = relayServer('review-approval')
  t.after(() => relay.cleanup())
  const url = await relay.start()
  const space = 'custom-' + randomUUID()
  async function post(body, path = 'automations') {
    const response = await fetch(url + '/api/desks/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ space, ...body }),
    })
    const { result, error } = await response.json()
    return { status: response.status, result, error }
  }
  const routine = { name: 'Report', fields: ['Metrics'], instructions: 'Report progress.' }
  assert.equal((await post({ action: 'create', routine }, 'routines')).status, 200)
  const schedule = {
    action: 'schedule',
    revision: 1,
    id: randomUUID(),
    reviewId: randomUUID(),
    dueAt: Date.now() + 3600_000,
    plan: { instructions: routine.instructions, inputs: ['5 deliveries'], preference: '', account: '' },
  }
  for (const reviewId of ['', null, 7, 'bad-id'])
    assert.equal((await post({ ...schedule, reviewId })).status, 400)
  assert.equal((await post({ action: 'inspect', reviewId: schedule.reviewId })).status, 400)
  const competing = [schedule, { ...schedule, id: randomUUID() }]
  const responses = await Promise.all(competing.map((body) => post(body)))
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  const winner = competing[responses.findIndex((r) => r.status === 200)]
  const { jobs } = (await post(winner)).result
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].id, winner.id)
  assert.equal(jobs[0].reviewId, winner.reviewId)
  assert.equal((await post({ ...winner, reviewId: randomUUID() })).status, 409)
  await relay.stop()
  assert.equal(await relay.start(), url)
  const resumed = (await post(winner)).result.jobs
  assert.equal(resumed.length, 1)
  assert.deepEqual(resumed[0].plan.inputs, [])
  const other = { ...winner, id: randomUUID(), plan: { ...winner.plan, inputs: ['Updated figures'] } }
  assert.equal((await post(other)).status, 409)
  assert.equal((await post({ ...other, action: 'once', dueAt: null })).status, 409)
  const deliberate = await post({ ...winner, id: randomUUID(), reviewId: randomUUID() })
  assert.equal(deliberate.result.jobs.length, 2)
  assert.deepEqual(deliberate.result.jobs[0].plan.inputs, schedule.plan.inputs)
})

test('learning uses only opted-in reports, rejects stale writes and remembers each client dismissal after restart', async (t) => {
  const relay = relayServer('learning')
  t.after(() => relay.cleanup())
  const url = await relay.start()
  const space = 'custom-' + randomUUID()
  async function post(path, body, status = 200, origin = url) {
    const response = await fetch(url + '/api/desks/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ space, ...body }),
    })
    const result = await response.json()
    assert.equal(response.status, status, result.error)
    return result
  }
  const inspect = async () => (await post('automations', { action: 'inspect' })).result
  const save = async (client, n) => {
    const entry = {
      id: randomUUID(),
      title: 'Week ' + n,
      inputs: [client, String(n) + ' deliveries'],
      output: 'Progress ' + n,
    }
    const { suggested } = await post('routines', { action: 'save', revision: 1, entry })
    return { id: entry.id, suggested }
  }
  await post('routines', {
    action: 'create',
    routine: { name: 'Report', fields: ['Client', 'Metrics'], instructions: 'Report progress.' },
  })
  await post('automations', { action: 'learning', enabled: true }, 403, 'https://example.org')
  assert.equal((await inspect()).learning.enabled, false)
  await save('Juniper', 1)
  await post('automations', { action: 'learning', enabled: true })
  const first = await save('Juniper', 2)
  assert.equal(first.suggested, undefined)
  const other = await save('Juniper East', 3)
  assert.equal(other.suggested, undefined)
  const second = await save('Juniper', 4)
  assert.equal(second.suggested, true)
  const correction = { action: 'correct', id: second.id, correction: 'Use plain language.' }
  await post('automations', correction, 400)
  await post('automations', { ...correction, expected: '' })
  await post('automations', { ...correction, expected: '', correction: 'Keep it short.' }, 409)
  const state = await inspect()
  assert.equal(state.learning.observations.find((e) => e.id === second.id).correction, correction.correction)
  assert.deepEqual(state.suggestion.exampleIds, [second.id, first.id])
  assert.equal(state.suggestion.preference, '')
  const east = await save('Juniper East', 5)
  const next = (await inspect()).suggestion
  assert.deepEqual(next.exampleIds, [east.id, other.id])
  await post('automations', { action: 'dismiss', id: state.suggestion.id }, 409)
  await post('automations', { action: 'dismiss', id: next.id })
  assert.equal((await inspect()).suggestion.id, state.suggestion.id)
  await post('automations', { action: 'dismiss', id: state.suggestion.id })
  await relay.stop()
  assert.equal(await relay.start(), url)
  assert.equal((await save('Juniper', 6)).suggested, undefined)
  assert.equal((await inspect()).suggestion, null)
  await post('automations', { action: 'forget', id: '*' })
  assert.deepEqual((await inspect()).learning, { enabled: true, observations: [] })
  assert.equal((await post('routines', { action: 'inspect' })).result.entries.length, 6)
})
