import assert from 'node:assert/strict'
import test from 'node:test'
import { createMembers, workerPayload } from '../src/teams/create.mjs'

function member(name, lead = false) {
  return {
    name,
    role: ' Reviewer ',
    instructions: ' Check regressions.\n',
    skin: 2,
    lead,
    model: ' test-model ',
    effort: ' high ',
    isolated: null,
  }
}

test('only new-agent fields reach the worker API, with explicit checkout defaults', () => {
  const captured = Object.freeze({
    ...member(' Sage '),
    id: 'old-agent',
    chat: [{ text: 'private' }],
    fork: 'source',
    importId: 'external',
    key: 'old-request',
    cwd: '/old',
    workerLimit: 18,
    task: 'assignment',
  })
  const fields = {
    name: 'Sage',
    role: 'Reviewer',
    instructions: 'Check regressions.',
    skin: 2,
    lead: false,
  }
  const p = Object.freeze({ isolated: true, workerLimit: 0 })
  assert.deepEqual(workerPayload(captured, p), {
    ...fields,
    model: 'test-model',
    effort: 'high',
    isolated: true,
  })
  assert.equal(workerPayload(captured, {}).isolated, false)
  assert.equal(workerPayload({ ...captured, isolated: false }, p).isolated, false)
  assert.equal(workerPayload({ ...captured, isolated: true }, {}).isolated, true)
  assert.deepEqual(workerPayload(captured, { ...p, demo: true }), fields)
})

test('requests run one at a time with the lead last and report progress in preview slots', async () => {
  const members = Object.freeze([member('Lead', true), member('Dev'), member('QA')])
  const calls = []
  const events = []
  let release
  const first = new Promise((resolve) => {
    release = resolve
  })
  const result = createMembers(
    members,
    {},
    async (action, payload) => {
      calls.push([action, payload.name])
      if (calls.length === 1) await first
      return 'id-' + payload.name
    },
    (index, state) => events.push([index, state]),
  )
  assert.deepEqual(calls, [['worker', 'Dev']])
  release()
  const states = await result
  assert.deepEqual(calls, [
    ['worker', 'Dev'],
    ['worker', 'QA'],
    ['worker', 'Lead'],
  ])
  assert.deepEqual(
    states,
    members.map(({ name }) => ({ status: 'created', id: 'id-' + name })),
  )
  assert.deepEqual(
    events,
    [1, 2, 0].flatMap((i) => [
      [i, { status: 'creating' }],
      [i, states[i]],
    ]),
  )
})

test('a partial failure preserves confirmed agents and leaves later agents and leadership untouched', async () => {
  const members = [member('Lead', true), member('Dev'), member('QA'), member('Docs')]
  const calls = []
  const states = await createMembers(members, {}, async (action, { name }) => {
    calls.push([action, name])
    if (name === 'QA') throw new Error('Checkout unavailable')
    return 'id-' + name
  })
  assert.deepEqual(calls, [
    ['worker', 'Dev'],
    ['worker', 'QA'],
  ])
  assert.deepEqual(states, [
    { status: 'pending' },
    { status: 'created', id: 'id-Dev' },
    { status: 'failed', error: 'Checkout unavailable' },
    { status: 'pending' },
  ])
})

test('only a lead request includes the active lead ID approved before dispatch', async () => {
  const archived = { id: 'old', lead: true, archived: true }
  const p = { workers: [archived] }
  assert.equal(workerPayload(member('Lead', true), p).expectedLeadId, null)
  p.workers.push({ id: 'approved', lead: true })
  assert.equal(workerPayload(member('Lead', true), { ...p, demo: true }).expectedLeadId, 'approved')
  const requests = []
  const lead = { ...member('Lead', true), expectedLeadId: 'untrusted', isolated: true }
  await createMembers([lead, member('Reviewer')], p, async (_type, fields) => {
    requests.push(fields)
    p.workers[1] = { id: 'new-lead', lead: true }
    return fields.name
  })
  assert.ok(!Object.hasOwn(requests[0], 'expectedLeadId'))
  assert.equal(requests[1].expectedLeadId, 'approved')
})

test('an unconfirmed response stops creation without retrying', async () => {
  let count = 0
  const states = await createMembers([member('A'), member('B')], {}, async () => {
    count++
    return null
  })
  assert.equal(count, 1)
  assert.equal(states[0].status, 'failed')
  assert.match(states[0].error, /confirm/)
  assert.equal(states[1].status, 'pending')
})

test('closing before or during a batch prevents further requests', async () => {
  let open = false
  const calls = []
  const run = () =>
    createMembers(
      [member('A'), member('B')],
      {},
      async (action, { name }) => {
        calls.push([action, name])
        open = false
        return 'id-' + name
      },
      undefined,
      () => open,
    )
  assert.deepEqual(await run(), [{ status: 'pending' }, { status: 'pending' }])
  open = true
  assert.deepEqual(await run(), [{ status: 'created', id: 'id-A' }, { status: 'pending' }])
  assert.deepEqual(calls, [['worker', 'A']])
})
