import assert from 'node:assert/strict'
import test from 'node:test'
import { missionFixture } from './mission-question-fixture.mjs'

test('a mission question gets a dedicated turn, one answer, and an exact durable receipt', async (t) => {
  const { c, p, act, ask, finish, starts, steers, boot } = await missionFixture(t)
  const [, web, api] = p.workers
  await act('task', { worker: api.id, title: 'Unrelated work' })
  const request = ask()
  assert.deepEqual(await Promise.all([act('message', request), act('message', request)]), [
    request.key,
    request.key,
  ])
  assert.equal(steers.length, 0)
  assert.equal(starts.length, 2)
  assert.equal(p.messages[0].state, 'sent')
  await finish('api', 'Unrelated answer')
  assert.equal(starts.length, 3)
  assert.equal(starts[2].threadId, api.codex)
  assert.equal(web.codex, undefined)
  assert.ok(starts[2].input[0].text.includes(request.text))
  assert.doesNotMatch(JSON.stringify(starts[2]), /Private stage result|Inspect private release plan/)
  const [m] = p.messages
  assert.equal(m.state, 'received')
  assert.equal(m.result, undefined)
  assert.equal(m.usageRoot, 'task:' + request.stage)
  assert.equal(m.task, undefined)
  assert.throws(() => c.agent(p, web, 'relay_ack', { id: m.id, result: 'Wrong recipient' }))
  c.agent(p, api, 'relay_ack', { id: m.id, result: 'Tests passed' })
  await finish('api', 'Do not overwrite the answer')
  assert.equal(m.result, 'Tests passed')
  assert.equal(m.state, 'acted')
  assert.equal(p.messages.length, 1)
  await assert.rejects(act('ack', { id: m.id, result: 'Second answer' }))
  const cold = boot()
  const action = { project: p.id, type: 'message', ...request }
  assert.equal(await cold.action(action), m.id)
  await assert.rejects(cold.action({ ...action, to: 'web' }))
  const [saved] = cold.snapshot().projects
  assert.equal(saved.messages.length, 1)
  assert.equal(saved.messages[0].result, 'Tests passed')
  assert.equal(saved.usage.roots.find((row) => row.root === m.usageRoot).total, 2)
  assert.equal(starts.length, 3)
})

test('mission questions require one active ID, a current recipient and a unique mission stage', async (t) => {
  const { p, act, ask, starts } = await missionFixture(t)
  const valid = ask()
  for (const bad of [
    { to: 'QA' },
    { mission: 'unknown' },
    { stage: 'plan' },
    { from: 'captain' },
    { replyTo: 'r' },
    { expectedOwner: undefined },
    { text: ' ' },
    { text: 'a'.repeat(4001) },
    { defer: true },
    { resume: valid.stage },
  ]) {
    await assert.rejects(act('message', { ...valid, ...bad }))
  }
  const api = p.workers[2]
  api.role = 'Editor'
  await assert.rejects(act('message', valid))
  const changed = ask()
  api.archived = true
  await assert.rejects(act('message', changed))
  api.archived = false
  p.workers.push({ ...api })
  await assert.rejects(act('message', changed))
  p.workers.pop()
  p.missions.push({ ...p.missions[0], id: 'other' })
  await assert.rejects(act('message', changed))
  assert.equal(p.messages.length, 0)
  assert.equal(starts.length, 1)
})

test('mission questions respect the mission budget even after the stage completed', async (t) => {
  const { act, ask, view, starts } = await missionFixture(t, 1)
  await act('message', ask())
  assert.equal(starts.length, 1)
  assert.equal(view().messages[0].state, 'sent')
  assert.ok(view().usage.waits.some((w) => w.mission === 'ship'))
  const [m] = view().messages
  assert.ok(m.canWithdraw)
  await act('task', { worker: 'api', title: 'Unrelated assignment' })
  assert.equal(starts.length, 1)
  await act('withdrawMessage', { id: m.id, expectedVersion: m.withdrawalVersion })
  assert.equal(view().messages[0].dismissed, true)
  assert.equal(starts.length, 2)
  assert.equal(starts[1].input[0].text, 'Unrelated assignment')
})

test('a question cannot resolve a permission request or steer its pending turn', async (t) => {
  const { act, c, ask, p, answers, starts, steers, finish } = await missionFixture(t)
  await act('task', { worker: 'api', title: 'Inspect tests' })
  const w = p.workers[2]
  await c.onRequest({
    id: 'permission',
    method: 'item/commandExecution/requestApproval',
    params: { threadId: w.codex, turnId: w.run.turn, command: 'example', reason: 'Requires permission' },
  })
  const [issue] = p.issues
  const request = ask()
  await act('message', request)
  assert.equal(issue.closed, undefined)
  assert.deepEqual(answers, [])
  assert.equal(p.messages[0].state, 'sent')
  assert.equal(steers.length, 0)
  await act('resolve', { id: issue.id, answer: 'Decline' })
  assert.equal(answers[0].result.decision, 'decline')
  assert.equal(starts.length, 2)
  assert.equal(steers.length, 0)
  await finish('api', 'No changes')
  assert.equal(starts.length, 3)
  assert.equal(p.messages[0].state, 'received')
})
