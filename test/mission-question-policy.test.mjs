import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { decisionGroups } from '../src/attention/decisions.mjs'
import { missionFixture } from './mission-question-fixture.mjs'

test('an idle mission recipient has one exact Inbox hold and recovers only the remaining question once', async (t) => {
  const { c, p, act, ask, view, starts, finish } = await missionFixture(t)
  const [, other, recipient] = p.workers
  assert.equal(other.name, recipient.name)
  p.effortPolicy = 'high'
  p.model = 'shared'
  const catalog = (efforts) => [{ id: 'shared', efforts }]
  c.client.models = catalog(['low', 'xhigh'])
  const first = ask(recipient.id)
  const next = { ...ask(recipient.id), text: 'Which suite should we run?' }
  function held(request) {
    const snapshot = view()
    const groups = decisionGroups([snapshot])
    assert.equal(groups.length, 1)
    assert.equal(groups[0].issues.length, 1)
    const [issue] = groups[0].issues
    assert.equal(issue.kind, 'effort')
    assert.equal(issue.worker, recipient.id)
    assert.equal(issue.message, request.key)
    assert.equal(issue.task, undefined)
    const message = snapshot.messages.find((m) => m.id === issue.message)
    assert.equal(message.missionQuestion, request.mission)
    assert.equal(message.usageRoot, 'task:' + request.stage)
    assert.equal(message.to, recipient.id)
    assert.equal(message.state, 'sent')
    assert.ok(message.canWithdraw)
    assert.equal(message.attempts?.length ?? 0, 0)
    assert.ok(!recipient.run)
    assert.equal(starts.length, 1)
    return message
  }
  await act('message', first)
  held(first)
  await act('message', next)
  const head = held(first)
  await act('withdrawMessage', { id: head.id, expectedVersion: head.withdrawalVersion })
  held(next)

  c.client.models = catalog(['low', 'medium', 'xhigh'])
  c.client.emit('ready')
  c.client.emit('ready')
  await flush()
  assert.deepEqual(decisionGroups([view()]), [])
  assert.equal(starts.length, 2)
  assert.equal(starts[1].threadId, recipient.codex)
  assert.equal(starts[1].effort, 'medium')
  assert.ok(starts[1].input[0].text.includes(next.text))
  assert.ok(!JSON.stringify(starts[1]).includes(first.text))
  assert.equal(other.codex, undefined)
  await finish(recipient.id, 'Run the integration suite.')
  assert.equal(await act('message', next), next.key)
  const { messages } = view()
  assert.equal(messages.length, 2)
  const withdrawn = messages.find((m) => m.id === first.key)
  assert.ok(withdrawn.dismissed)
  assert.equal(withdrawn.attempts?.length ?? 0, 0)
  const delivered = messages.find((m) => m.id === next.key)
  assert.equal(delivered.attempts.length, 1)
  assert.equal(delivered.state, 'acted')
  assert.equal(delivered.result, 'Run the integration suite.')
  assert.equal(starts.length, 2)
  assert.deepEqual(decisionGroups([view()]), [])
})
