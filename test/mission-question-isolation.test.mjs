import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { missionFixture } from './mission-question-fixture.mjs'

test('ordinary messages wait outside a mission question and drain once its answer is linked', async (t) => {
  const { act, ask, p, view, finish, starts, steers, c } = await missionFixture(t)
  const question = await act('message', ask())
  const api = p.workers.find((w) => w.id === 'api')
  const queued = await act('message', { kind: 'message', to: 'api', text: 'Next topic' })
  c.pump(p)
  await flush()
  assert.equal(api.run.delivery, question)
  assert.equal(steers.length, 0)
  assert.equal(starts.length, 2)
  assert.equal(view().messages[0].state, 'sent')
  assert.equal(view().messages[0].attempt, undefined)
  await finish('api', 'Checks passed')
  const [followup, original] = view().messages
  assert.equal(original.id, question)
  assert.equal(original.state, 'acted')
  assert.equal(original.result, 'Checks passed')
  assert.equal(followup.id, queued)
  assert.equal(followup.state, 'received')
  assert.equal(api.run.delivery, queued)
  assert.notEqual(original.attempt, followup.attempt)
  assert.equal(starts.length, 3)
  assert.match(starts[2].input[0].text, /Next topic/)
  assert.equal(steers.length, 0)

  // Restore ordinary steering on the immediately following delivery.
  await act('message', { kind: 'message', to: 'api', text: 'Related update' })
  assert.equal(steers.length, 1)
  assert.equal(steers[0].expectedTurnId, api.run.turn)
  await finish('api', 'New topic handled')
  assert.equal(starts.length, 3)
  assert.equal(view().messages.find((m) => m.id === question).result, 'Checks passed')
})

test('peer handoffs remain queued after explicit acknowledgment until the mission turn ends', async (t) => {
  const { p, c, act, ask, finish, starts, steers } = await missionFixture(t)
  const question = await act('message', ask())
  const [, web, api] = p.workers
  c.agent(p, api, 'relay_ack', { id: question, result: 'Ready' })
  await act('task', { worker: web.id, title: 'Inspect API' })
  const { message } = c.agent(p, web, 'relay_send', { kind: 'handoff', to: api.id, text: 'Patch ready' })
  await flush()
  assert.equal(steers.length, 0)
  assert.equal(starts.length, 3)
  assert.equal(p.messages[0].state, 'sent')
  await finish('api', 'Other text')
  assert.equal(starts.length, 4)
  assert.equal(api.run.delivery, message)
  assert.equal(p.messages[1].result, 'Ready')
})

for (const mode of ['steer', 'no output', 'missing final text', 'interrupt']) {
  test(
    'a mission question with ' +
      mode +
      ' retains the receipt without attributing ambiguous prose or resending',
    async (t) => {
      const { p, c, ask, act, finish, starts, steers, boot } = await missionFixture(t)
      const request = ask()
      const question = await act('message', request)
      const api = p.workers[2]
      const turn = api.run.turn
      if (mode === 'steer') {
        await act('chat', { worker: api.id, text: 'Change direction', expectedTurnId: turn })
        assert.equal(steers.length, 1)
        await finish('api', 'Answer to a different prompt')
      } else {
        if (mode === 'missing final text') {
          for (const item of [
            { id: 'progress', phase: 'commentary', text: 'Checking…' },
            { id: 'final', phase: 'final_answer' },
          ])
            c.onEvent({
              method: 'item/completed',
              params: { threadId: api.codex, turnId: turn, item: { type: 'agentMessage', ...item } },
            })
        }
        if (mode === 'interrupt') await act('interrupt', { worker: api.id, expectedTurnId: turn })
        await c.finish(p, api, { id: turn, status: mode === 'interrupt' ? 'interrupted' : 'completed' })
      }
      const cold = boot()
      const [restored] = cold.projects
      cold.pump(restored)
      await flush()
      const [m] = restored.messages
      assert.equal(m.state, 'received')
      assert.equal(m.result, undefined)
      assert.equal(m.attempts.length, 1)
      assert.equal(m.attempt, m.attempts[0].id)
      assert.equal(m.attempts[0].status, mode === 'interrupt' ? 'interrupted' : 'completed')
      assert.equal(await cold.action({ project: p.id, type: 'message', ...request }), question)
      await cold.action({
        project: p.id,
        type: 'ack',
        key: 'record',
        id: question,
        result: 'Verified by developer',
      })
      assert.equal(m.actedByUser, true)
      assert.equal(m.result, 'Verified by developer')
      assert.equal(starts.length, 2)
    },
  )
}
