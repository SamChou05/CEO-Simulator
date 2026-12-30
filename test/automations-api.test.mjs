import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { loginHost } from './helpers/login-host.mjs'
import { relayServer } from './helpers/relay-server.mjs'

async function approvals(origin, account) {
  const space = 'custom-' + randomUUID()
  async function post(body, path = 'automations') {
    const url = origin()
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
    plan: { instructions: routine.instructions, inputs: ['5 deliveries'], preference: '', account },
  }
  return { post, schedule }
}

async function offline(response) {
  const { status, result, error } = await response
  assert.equal(status, 409)
  assert.equal(result, undefined)
  assert.match(error, /Reconnect.*Codex account.*inputs have not been submitted/i)
}

test('offline one-time and weekly approvals leave no job, run or change to saved inputs', async (t) => {
  const relay = relayServer('approval-offline')
  t.after(() => relay.cleanup())
  const url = await relay.start()
  assert.equal((await relay.state()).online, false)
  const { post, schedule } = await approvals(() => url, '')
  const entry = {
    id: randomUUID(),
    title: 'Before approval',
    inputs: ['Original metrics'],
    output: 'Local report',
  }
  assert.equal((await post({ action: 'save', revision: 1, entry }, 'routines')).status, 200)
  const snapshot = await post({ action: 'inspect' }, 'routines')
  assert.equal(snapshot.result.entries[0].id, entry.id)
  const before = await post({ action: 'inspect' })
  assert.deepEqual(before.result.jobs, [])
  assert.equal((await post({ ...schedule, dueAt: null })).status, 400)
  assert.equal((await post({ ...schedule, plan: { ...schedule.plan, inputs: [] } })).status, 400)
  await offline(post(schedule))
  await offline(post({ ...schedule, action: 'once', dueAt: null }))
  assert.deepEqual(await post({ action: 'inspect' }), before)
  await relay.stop()
  assert.equal(await relay.start(), url)
  assert.deepEqual(await post({ action: 'inspect' }), before)
  assert.deepEqual(await post({ action: 'inspect' }, 'routines'), snapshot)
})

test('one review accepts one approval across concurrent windows, retries and process restarts', async (t) => {
  const host = loginHost(t, 'review-approval')
  const work = await host.boot()
  assert.ok(work.online && work.signedIn)
  const { post, schedule } = await approvals(() => host.url, work.id)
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
  const restarted = await host.boot()
  assert.equal(restarted.id, work.id)
  assert.ok(restarted.online && restarted.signedIn)
  const resumed = (await post(winner)).result.jobs
  assert.equal(resumed.length, 1)
  assert.deepEqual(resumed[0].plan.inputs, [])
  const other = { ...winner, id: randomUUID(), plan: { ...winner.plan, inputs: ['Updated figures'] } }
  assert.equal((await post(other)).status, 409)
  assert.equal((await post({ ...other, action: 'once', dueAt: null })).status, 409)
  const deliberate = await post({ ...winner, id: randomUUID(), reviewId: randomUUID() })
  assert.equal(deliberate.result.jobs.length, 2)
  assert.deepEqual(deliberate.result.jobs[0].plan, schedule.plan)
  assert.equal(host.trace(), '')
})

test('a disconnected named profile cannot fall back to Default, but accepted receipts remain readable', async (t) => {
  const host = loginHost(t, 'approval-held')
  const work = await host.boot()
  assert.ok(work.online && work.signedIn)
  const { post, schedule } = await approvals(() => host.url, work.id)
  const approved = await post(schedule)
  assert.equal(approved.status, 200)
  const [job] = approved.result.jobs
  assert.deepEqual(job.plan, schedule.plan)
  const paused = await post({ action: 'pause', id: job.id, generation: job.generation })
  assert.equal(paused.status, 200)
  host.login('replacement')
  await host.call('reconnect')
  const [primary, held] = (await host.state()).accounts
  assert.ok(primary.online && primary.signedIn)
  assert.equal(held.id, work.id)
  assert.ok(held.accountChanged && !held.online)
  const fresh = { ...schedule, id: randomUUID(), reviewId: randomUUID() }
  await offline(post(fresh))
  await offline(post({ ...fresh, action: 'once', dueAt: null }))
  await offline(post({ ...fresh, plan: { ...fresh.plan, account: 'missing-profile' } }))
  await offline(post({ action: 'resume', id: job.id, generation: paused.result.jobs[0].generation }))
  assert.deepEqual(await post(schedule), paused)
  assert.deepEqual(paused.result.jobs[0].plan, schedule.plan)

  const locked = await host.boot()
  assert.ok(locked.loginReview && !locked.online)
  const receipt = await post(schedule)
  assert.equal(receipt.status, 200)
  assert.equal(receipt.result.jobs.length, 1)
  const [recovered] = receipt.result.jobs
  assert.equal(recovered.id, job.id)
  assert.deepEqual(recovered.plan.inputs, [])
  const supply = { action: 'supply', id: job.id, generation: recovered.generation, inputs: ['Fresh figures'] }
  await offline(post(supply))
  assert.deepEqual(await post({ action: 'inspect' }), receipt)

  host.login('original')
  await host.call('reconnect')
  await host.call('confirmLogin', { accountId: work.id, expectedLoginReview: locked.loginReview })
  const supplied = await post(supply)
  assert.equal(supplied.status, 200)
  assert.deepEqual(supplied.result.jobs[0].plan.inputs, supply.inputs)
  const retry = await post(fresh)
  assert.equal(retry.status, 200)
  assert.equal(retry.result.jobs.length, 2)
  assert.deepEqual(retry.result.jobs[0].plan, fresh.plan)
  assert.equal(host.trace(), '')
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

test('a shared project cannot restore cross-client suggestions after forgetting and restarting', async (t) => {
  const relay = relayServer('learning-ids')
  t.after(() => relay.cleanup())
  const url = await relay.start()
  const space = 'custom-' + randomUUID()
  async function post(body, path = 'automations') {
    const response = await fetch(url + '/api/desks/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: url },
      body: JSON.stringify({ space, ...body }),
    })
    assert.equal(response.status, 200)
    return (await response.json()).result
  }
  const save = async (client, n) => {
    const id = randomUUID()
    const entry = {
      id,
      title: 'Renewals',
      inputs: ['Contracts', client, String(n)],
      output: n + ' signed agreements.',
    }
    await post({ action: 'save', revision: 1, entry }, 'routines')
    await post({ action: 'correct', id, expected: '', correction: 'Use plain language.' })
    return id
  }
  const routine = {
    name: 'Renewal log',
    fields: ['Project', 'Customer ID', 'Signed'],
    instructions: 'Summarize this week.',
  }
  await post({ action: 'create', routine }, 'routines')
  await post({ action: 'learning', enabled: true })
  const a = await save('G-317', 8)
  const b = await save('G-318', 12)
  const inspect = () => post({ action: 'inspect' })
  assert.equal((await inspect()).suggestion, null)
  const next = await save('G-317', 10)
  const { suggestion } = await inspect()
  assert.deepEqual(suggestion.exampleIds, [next, a])
  assert.equal(suggestion.preference, 'Use plain language.')
  await post({ action: 'forget', id: a })
  await relay.stop()
  assert.equal(await relay.start(), url)
  assert.equal((await inspect()).suggestion, null)
  const last = await save('G-318', 16)
  assert.deepEqual((await inspect()).suggestion.exampleIds, [last, b])
  assert.equal((await post({ action: 'inspect' }, 'routines')).entries.length, 4)
})
