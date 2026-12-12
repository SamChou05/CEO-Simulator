import assert from 'node:assert/strict'
import test from 'node:test'
import { readQuota } from '../server/usage/quota.mjs'

// Pure fixtures only. The transport records the full argument list so the
// tests also catch accidental forwarding of the project or request payload.
function fixture(reply, { online = true, signedIn = true, demo = false } = {}) {
  const calls = []
  const client = {
    online,
    signedIn,
    async rpc(...args) {
      calls.push(args)
      if (reply instanceof Error) throw reply
      return reply
    },
  }
  const p = {
    id: 'example',
    cwd: '/fixture/private-project',
    demo,
    calls: {},
    usage: { limits: { turns: 5, concurrent: 2 }, workers: {}, waits: {} },
    workers: [{ id: 'agent', codex: 'private-thread', run: { task: 'task' } }],
    tasks: [{ id: 'task', worker: 'agent', status: 'working' }],
    events: [],
  }
  const before = structuredClone(p)
  const read = async (params = {}) => {
    const a = { type: 'readQuota', project: p.id, key: 'read-key', ...params }
    try {
      return await readQuota(client, p, a)
    } finally {
      assert.deepEqual(p, before)
    }
  }
  return { calls, read, client }
}

const rpc = ['account/rateLimits/read']
const primary = { usedPercent: 0, windowDurationMins: 300, resetsAt: 1800000000 }
const secondary = { usedPercent: 100, windowDurationMins: 10080, resetsAt: 1800040000 }
const windows = [
  { kind: 'primary', usedPercent: 0, minutes: 300, resetsAt: 1800000000000 },
  { kind: 'secondary', usedPercent: 100, minutes: 10080, resetsAt: 1800040000000 },
]

test('demo, offline, signed-out and invalid requests never call Codex', async () => {
  for (const [options, status] of [
    [{ demo: true }, 'demo'],
    [{ online: false }, 'offline'],
    [{ signedIn: false }, 'signedOut'],
  ]) {
    const { read, calls } = fixture({}, options)
    assert.deepEqual(await read(), { status })
    assert.deepEqual(calls, [])
  }
  const { read, calls } = fixture({})
  assert.deepEqual(await read({ type: 'usageLimits' }), { status: 'unavailable' })
  assert.deepEqual(calls, [])
})

test('quota reads use one fixed RPC and return only approved window fields', async () => {
  const limits = {
    limitId: 'codex',
    limitName: 'Private name',
    primary: { ...primary, extra: 'private' },
    secondary,
    credits: { hasCredits: true, unlimited: false, balance: 'private' },
    individualLimit: { private: true },
    planType: 'enterprise',
    spendControlReached: false,
    rateLimitReachedType: 'workspace_member_usage_limit_reached',
  }
  const response = {
    rateLimits: { ...limits, primary: { usedPercent: 57 } },
    rateLimitsByLimitId: {
      'private-bucket': { limitId: 'private-id', primary: { usedPercent: 18 } },
      codex: limits,
    },
    rateLimitResetCredits: { availableCount: 1, credits: [{ id: 'private-credit' }] },
  }
  const original = structuredClone(response)
  const { read, calls } = fixture(response)
  const start = Date.now()
  const result = await read({ method: 'account/read', params: { refreshToken: true }, limitId: 'private' })
  assert.deepEqual(calls, [rpc])
  assert.ok(
    Number.isSafeInteger(result.checkedAt) && start <= result.checkedAt && result.checkedAt <= Date.now(),
  )
  assert.deepEqual(result, {
    status: 'ok',
    checkedAt: result.checkedAt,
    buckets: [
      { label: 'Codex', windows },
      {
        label: 'Additional limit 1',
        windows: [{ kind: 'primary', usedPercent: 18, minutes: null, resetsAt: null }],
      },
    ],
  })
  assert.deepEqual(response, original)
})

test('historical snapshots are read once and remain refreshable with the same request key', async () => {
  const response = { rateLimits: { primary, secondary }, rateLimitsByLimitId: null }
  const { read, calls } = fixture(response)
  const initial = await read()
  assert.deepEqual(initial.buckets, [{ label: 'Codex', windows }])
  response.rateLimits = { secondary }
  response.rateLimitsByLimitId = { codex: { primary: { usedPercent: -7 } } }
  assert.deepEqual((await read()).buckets, [{ label: 'Codex', windows: [windows[1]] }])
  assert.deepEqual(calls, [rpc, rpc])
  assert.deepEqual(initial.buckets, [{ label: 'Codex', windows }])
})

test('the multi-bucket view replaces its duplicate and returns at most eight valid buckets', async () => {
  const codex = { limitId: 'codex', primary, secondary }
  const rateLimitsByLimitId = { empty: null, invalid: { primary: { usedPercent: 135 } } }
  for (let i = 1; i <= 12; i++) rateLimitsByLimitId['bucket-' + i] = { primary: { usedPercent: i } }
  rateLimitsByLimitId.codex = codex
  const { read } = fixture({ rateLimits: codex, rateLimitsByLimitId })
  const { buckets } = await read()
  assert.equal(buckets.length, 8)
  assert.deepEqual(buckets[0], { label: 'Codex', windows })
  for (let i = 1; i < buckets.length; i++) {
    assert.equal(buckets[i].label, 'Additional limit ' + i)
    assert.equal(buckets[i].windows.length, 1)
  }
  const legacy = { limitId: 'legacy', primary, secondary }
  const alias = fixture({ rateLimits: legacy, rateLimitsByLimitId: { legacy } })
  assert.deepEqual((await alias.read()).buckets, [{ label: 'Codex', windows }])
})

test('an exact indexed match takes priority over the legacy copy even with a nonstandard limit ID', async () => {
  const legacy = { limitId: 'private', primary: { ...primary, usedPercent: 28 } }
  const indexed = { ...legacy, primary: { ...primary, usedPercent: 100 } }
  const { read } = fixture({ rateLimits: legacy, rateLimitsByLimitId: { private: indexed } })
  assert.deepEqual((await read()).buckets, [
    { label: 'Codex', windows: [{ ...windows[0], usedPercent: 100 }] },
  ])
  indexed.primary.usedPercent = -1
  assert.deepEqual((await read()).buckets, [
    { label: 'Codex', windows: [{ ...windows[0], usedPercent: 28 }] },
  ])
})

test('malformed percentages cannot imply availability and optional timing data is independently validated', async () => {
  for (const usedPercent of [undefined, null, false, '22', -1, 101, 50.2, Infinity, NaN]) {
    const { read } = fixture({ rateLimits: { primary: { usedPercent }, secondary } })
    assert.deepEqual((await read()).buckets, [{ label: 'Codex', windows: [windows[1]] }])
  }
  for (const value of [null, '60', false, 0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN]) {
    const { read } = fixture({
      rateLimits: {
        primary: { ...primary, windowDurationMins: value },
        secondary: { ...secondary, resetsAt: value },
      },
    })
    assert.deepEqual((await read()).buckets[0].windows, [
      { ...windows[0], minutes: null },
      { ...windows[1], resetsAt: null },
    ])
  }
  const { read } = fixture({
    rateLimits: {
      primary: { ...primary, resetsAt: 253402300799 },
      secondary: { ...secondary, resetsAt: 253402300800 },
    },
  })
  assert.deepEqual((await read()).buckets[0].windows, [
    { ...windows[0], resetsAt: 253402300799000 },
    { ...windows[1], resetsAt: null },
  ])
})

test('unsupported clients, empty data and transport failures expose no private diagnostics', async () => {
  const client = { online: true, signedIn: true }
  assert.deepEqual(await readQuota(client, { id: 'example' }, { type: 'readQuota' }), {
    status: 'unavailable',
  })
  for (const response of [
    undefined,
    null,
    {},
    { rateLimitsByLimitId: [{ primary }] },
    { rateLimits: { credits: { balance: 'private' } } },
    { rateLimitsByLimitId: { codex: { primary: { usedPercent: -1 } } } },
    new Error('Private provider diagnostic with account details'),
  ]) {
    const { read, calls } = fixture(response)
    assert.deepEqual(await read(), { status: 'unavailable' })
    assert.deepEqual(calls, [rpc])
  }
})

test('disconnecting or signing out during a read discards the pending account information', async () => {
  for (const [field, status] of [
    ['online', 'offline'],
    ['signedIn', 'signedOut'],
  ]) {
    const { promise, resolve } = Promise.withResolvers()
    const { read, client, calls } = fixture(promise)
    const pending = read()
    assert.deepEqual(calls, [rpc])
    client[field] = false
    resolve({ rateLimits: { primary } })
    assert.deepEqual(await pending, { status })
  }
})

test('a stalled read times out once without retries or mutations', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { read, calls } = fixture(new Promise(() => {}))
  const pending = read()
  await Promise.resolve()
  t.mock.timers.tick(8000)
  assert.deepEqual(await pending, { status: 'unavailable' })
  assert.deepEqual(calls, [rpc])
})
