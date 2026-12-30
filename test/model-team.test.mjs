import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { setImmediate as flush } from 'node:timers/promises'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

async function setup(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Team', temporaryRepository(t), 'main')
  Object.assign(p, { model: 'astra', effort: 'low', workerLimit: 4, defaultReview: false })
  db.save(p)
  const native = []
  const models = (id) => [{ id, name: id, efforts: ['low'], defaultEffort: 'low' }]
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    accountDefault: 'astra',
    models: models('astra'),
    rpc: async (method) => {
      native.push(method)
      throw Error('Unexpected native session')
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => {
      native.push('checkout')
    },
  })
  const project = c.projects[0]
  const act = (type, data) => c.action({ type, key: id(), project: project.id, ...data })
  const worker = await act('worker', { name: 'Captain', role: 'Coordinate', lead: true })
  const w = project.workers[0]
  w.chat.push({ id: id(), role: 'user', text: 'PRIVATE THREAD', at: Date.now() })
  c.subagents.personal = {
    rows: [{ state: 'Ready', id: 'personal', name: 'claude', generation: 1, models: models('sonnet') }],
  }
  c.subagents.google.push({
    profile: { accountId: 'google' },
    state: 'Ready',
    models: models('helium'),
    generation: 1,
  })
  for (const provider of ['copilot', 'grok'])
    c.subagents.connectedHelpers.set(provider, {
      provider,
      row: { id: provider, name: provider, state: 'Ready', generation: 1, models: models(provider) },
    })
  const choices = Object.fromEntries(c.subagents.snapshot().map((a) => [a.provider, a.choices[0].key]))
  const task = (args = {}) =>
    act('task', {
      worker,
      title: 'Compare two algorithms',
      context: 'public',
      modelLeadKey: choices.claude,
      subagentKeys: [choices.codex],
      review: false,
      ...args,
    })
  const calls = []
  c.subagents.answer = async (route, prompt, job, confirm) => {
    confirm()
    calls.push([route.provider, prompt])
    if (prompt.includes('Lead this text-only'))
      return JSON.stringify({ requests: [{ route: 1, goal: 'Compare runtimes' }] })
    if (prompt.includes('Give the final')) return 'Final report'
    return 'Independent review'
  }
  return { c, p: project, w, act, worker, task, calls, native, choices, db }
}

test('all 20 cross-provider directions return an approved report to the same lead without the native thread', async (t) => {
  const { c, p, w, task, calls, native, choices, db } = await setup(t)
  for (const [a, lead] of Object.entries(choices))
    for (const [b, helper] of Object.entries(choices)) {
      if (a === b) continue
      calls.length = 0
      const key = id()
      const data = { key, modelLeadKey: lead, subagentKeys: [helper] }
      await task(data)
      await flush()
      const row = p.tasks.at(-1)
      assert.equal(row.status, 'completed', JSON.stringify([a, b, row, p.issues]))
      assert.equal(row.result, 'Final report')
      assert.equal(row.subagentGrant.lead.provider, a)
      assert.equal(row.subagents[0].provider, b)
      assert.equal(row.subagents[0].status, 'completed')
      assert.equal(row.attempts[0].noCheckout, true)
      assert.equal(row.attempts[0].cwd, '')
      assert.equal(w.chat.at(-1).text, 'Final report')
      assert.equal(w.run, null)
      assert.equal(p.usage.roots['task:' + key].total, 3)
      assert.equal(db.load()[0].tasks.at(-1).result, 'Final report')
      await task(data)
      assert.deepEqual(
        calls.map(([x]) => x),
        [a, b, a],
      )
      assert.ok(!JSON.stringify(calls).includes('PRIVATE THREAD'))
      assert.ok(!JSON.stringify(calls).includes(helper))
      assert.match(calls[1][1], /Compare runtimes/)
      assert.match(calls[2][1], /Independent review/)
      assert.deepEqual(native, [])
      assert.equal(c.subagents.jobs.size, 0)
    }
})

test('a standalone text lead can run with its native queue owner offline and answer directly', async (t) => {
  const { c, p, task, native, choices } = await setup(t)
  c.client.online = false
  c.subagents.answer = async () => '{"answer":"No second opinion needed"}'
  await task({ subagentKeys: [choices.gemini] })
  await flush()
  assert.equal(p.tasks[0].result, 'No second opinion needed')
  assert.equal(p.usage.roots['task:' + p.tasks[0].id].total, 1)
  assert.deepEqual(native, [])
})

test('decline invalid approvals, checkouts and credentials before spending quota', async (t) => {
  const { task, choices, calls, p } = await setup(t)
  for (const bad of [
    { turnCeiling: 2 },
    { files: 'file' },
    { context: 'token="abcdef12345"' },
    { subagentKeys: [choices.claude] },
    { modelLeadKey: 'old' },
    { modelLeadKey: null },
    { subagentKeys: [] },
    { subagentKeys: undefined },
    { claudeHandoff: true },
    { delegation: { mode: 'off' } },
  ])
    await assert.rejects(task(bad))
  assert.equal(p.tasks.length, 0)
  assert.deepEqual(calls, [])
})

test('stale queued selection cannot fall through to native checkout', async (t) => {
  const { c, p, task, choices, calls, native } = await setup(t)
  p.paused = true
  await task({ subagentKeys: [choices.gemini] })
  c.subagents.google[0].generation++
  p.paused = false
  c.pump(p)
  await flush()
  assert.equal(p.tasks[0].status, 'failed')
  assert.deepEqual(calls, [])
  assert.deepEqual(native, [])
})

test('a helper cannot replace the lead when its login changes, and an unapproved plan cannot dispatch', async (t) => {
  for (const change of [true, false]) {
    const { c, p, task, native } = await setup(t)
    let n = 0
    c.subagents.answer = async () => {
      if (++n === 1) return JSON.stringify({ requests: [{ route: change ? 1 : 2, goal: 'One thing' }] })
      c.subagents.personal.rows[0].generation++
      return 'Wrong login'
    }
    await task()
    await flush()
    assert.equal(p.tasks[0].status, 'failed')
    assert.equal(p.tasks[0].result, undefined)
    assert.equal(n, change ? 2 : 1)
    assert.deepEqual(native, [])
  }
})

test('independent consultations overlap within slots and the lead gets every report once', async (t) => {
  for (const slots of [1, 2]) {
    const { p, c, task, choices } = await setup(t)
    p.workerLimit = 1 + slots
    let active = 0,
      peak = 0
    c.subagents.answer = async (route, prompt, job, confirm) => {
      confirm()
      if (prompt.includes('Lead this text-only'))
        return JSON.stringify({
          requests: [1, 2, 3].map((route) => ({ route, goal: 'Analyze sample ' + route })),
        })
      if (prompt.includes('Give the final')) {
        const payload = JSON.parse(prompt.split('\n').at(-1))
        assert.deepEqual(payload.reports.map((r) => r.result).sort(), ['codex', 'gemini', 'grok'])
        return 'combined'
      }
      peak = Math.max(peak, ++active)
      await flush()
      active--
      return route.provider
    }
    await task({ subagentKeys: [choices.codex, choices.gemini, choices.grok], turnCeiling: 5 })
    await Promise.all([...c.subagents.jobs].map((j) => j.done))
    assert.equal(p.tasks[0].result, 'combined')
    assert.equal(peak, slots)
    assert.equal(Object.values(p.usage.roots)[0].total, 5)
  }
})

test('reserve synthesis within the ceiling and reject extra calls before starting a helper', async (t) => {
  const { p, c, task, choices } = await setup(t)
  let calls = 0
  c.subagents.answer = async (route, prompt) => {
    calls++
    assert.match(prompt, /Choose 1 to 1 distinct/)
    return JSON.stringify({ requests: [1, 2].map((route) => ({ route, goal: 'extra' })) })
  }
  await task({ subagentKeys: [choices.codex, choices.gemini], turnCeiling: 3 })
  await flush()
  assert.equal(calls, 1)
  assert.equal(p.tasks[0].status, 'failed')
  assert.equal(p.tasks[0].subagents, undefined)
})

test('interrupt the active helper without sending a native stop or synthesizing an answer', async (t) => {
  const { p, c, task, worker, act, native, choices } = await setup(t)
  const ready = Promise.withResolvers()
  c.subagents.answer = async (route, prompt, job) => {
    if (route.provider === 'claude') return '{"requests":[{"route":1,"goal":"review"}]}'
    return new Promise((resolve, reject) => {
      job.cancel = () => reject(Error('Interrupted'))
      ready.resolve()
    })
  }
  await task({ subagentKeys: [choices.gemini] })
  await ready.promise
  c.client.emit('offline', 'Unrelated connection closed')
  await assert.rejects(act('chat', { worker, text: 'Change direction' }))
  await act('interrupt', { worker })
  await flush()
  assert.equal(p.tasks[0].status, 'interrupted')
  assert.equal(p.tasks[0].subagents[0].status, 'interrupted')
  assert.equal(c.subagents.jobs.size, 0)
  assert.deepEqual(native, [])
  await assert.rejects(act('resume', { id: p.tasks[0].id }), /new task/)
})

test('different models on one subscription can consult each other and complete review', async (t) => {
  const { c, p, task, calls, choices, act } = await setup(t)
  c.subagents.personal.rows[0].models.push({ id: 'opus', name: 'Opus' })
  const second = c.subagents.snapshot().find((a) => a.personal).choices[1]
  await task({ modelLeadKey: second.key, subagentKeys: [choices.claude], review: true })
  await flush()
  assert.deepEqual(
    calls.map(([p]) => p),
    ['claude', 'claude', 'claude'],
  )
  assert.equal(p.tasks[0].subagents[0].model, 'sonnet')
  assert.equal(p.tasks[0].status, 'blocked')
  const issue = c.snapshot().projects[0].issues[0]
  await act('resolve', { id: issue.id, answer: 'Accept result', expectedAnswerVersion: issue.answerVersion })
  assert.equal(p.tasks[0].status, 'completed')
})
