import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

function fixture(t, pause) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Roster', '/fixture', 'main')
  seed.workers = [
    { id: 'author', name: 'Docs' },
    { id: 'review', name: 'Reviewer' },
    { id: 'other', name: 'Tests' },
  ].map((w) => ({ ...w, role: 'Developer', codex: 'thread-' + w.id, chat: [] }))
  db.save(seed)
  const starts = []
  const steers = []
  let reply
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (_, response) => (reply = response),
    async rpc(method, params) {
      if (method === 'turn/steer') steers.push(params)
      if (method !== 'turn/start') return {}
      starts.push(params)
      return { turn: { id: id() } }
    },
  })
  const checkout = { branch: 'main', dirty: false }
  const c = new Coordinator(db, client, undefined, { observeCheckout: () => checkout })
  c.bind = async () => {}
  const [p] = c.projects
  const [author, reviewer, other] = p.workers
  async function act(type, fields) {
    const result = await c.action({ project: p.id, type, key: id(), ...fields })
    await flush()
    return result
  }
  const rename = (worker, name) => act('editWorker', { id: worker.id, name, role: worker.role })
  async function delay(send, change) {
    const gate = Promise.withResolvers()
    const original = c[pause]
    let waiting = false
    c[pause] = () => {
      c[pause] = original
      waiting = true
      return gate.promise
    }
    await send()
    await flush()
    assert.ok(waiting && reviewer.run.delivery && !reviewer.run.turn)
    await change()
    gate.resolve(checkout)
    await flush()
    const calls = starts.filter((call) => call.threadId === reviewer.codex)
    assert.equal(calls.length, 1)
    return calls[0]
  }
  async function tool(tool, args, callId = id()) {
    reply = undefined
    await c.onRequest({
      id: id(),
      method: 'item/tool/call',
      params: { threadId: reviewer.codex, turnId: reviewer.run.turn, callId, tool, arguments: args },
    })
    await flush()
    assert.ok(reply)
    return reply
  }
  const finish = async (worker, text) => {
    worker.run.output = text
    await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
    await flush()
  }
  t.after(() => assert.deepEqual(steers, []))
  return { c, p, db, client, author, reviewer, other, act, rename, delay, tool, finish, starts }
}

for (const pause of ['bind', 'observeCheckout']) {
  for (const explicit of [true, false]) {
    test(
      'a peer question follows the current author during ' + pause + (explicit ? ' · linked' : ' · unlinked'),
      async (t) => {
        const { c, p, db, client, author, reviewer, other, act, rename, delay, tool, finish, starts } =
          fixture(t, pause)
        const task = await act('task', { worker: author.id, title: 'Publish the contract' })
        const call = await delay(
          () =>
            c.agent(p, author, 'relay_send', { kind: 'question', to: reviewer.id, text: 'Which endpoint?' }),
          async () => {
            await finish(author, 'Waiting for review')
            await rename(author, 'Writer')
            await rename(other, 'Docs')
          },
        )
        const [question] = p.messages
        const text = call.input[0].text
        const team = await tool('relay_team', { rosterOnly: true })
        assert.equal(team.success, true)
        const { team: roster } = JSON.parse(team.contentItems[0].text)
        assert.ok(
          groupText(call.additionalContext).includes('Team and file ownership: ' + JSON.stringify(roster)),
        )
        assert.equal(roster.find((w) => w.name === 'Writer').assignments[0].id, task)
        const to = /^Relay question from (.+?) \(ID /.exec(text)[1]
        client.emit('event', {
          method: 'item/completed',
          params: {
            threadId: reviewer.codex,
            turnId: reviewer.run.turn,
            item: {
              type: 'userMessage',
              id: id(),
              clientId: call.clientUserMessageId,
              content: call.input,
            },
          },
        })
        const answer = { kind: 'message', to, text: '/profile', ...(explicit && { replyTo: question.id }) }
        const result = await tool('relay_send', answer, 'reply')
        assert.equal(
          result.success,
          explicit,
          JSON.stringify({ to, result, recipients: p.messages.map((m) => m.to) }),
        )
        assert.equal(to, 'Writer')
        assert.match(text, /relay_send to Writer with replyTo/)
        assert.equal(reviewer.chat.find((row) => row.id === question.id).text, text)
        if (explicit) assert.deepEqual(await tool('relay_send', answer, 'reply'), result)
        else assert.match(result.contentItems[0].text, /replyTo/)
        await finish(reviewer, explicit ? 'Private follow-up' : '/profile')
        const { messages } = db.load()[0]
        assert.equal(messages.length, 2)
        assert.equal(messages[0].replyTo, question.id)
        assert.equal(messages[0].to, author.id)
        assert.equal(messages[0].text, '/profile')
        assert.equal(messages[1].state, 'acted')
        assert.equal(author.run.task, task)
        assert.deepEqual(
          starts.map((x) => x.threadId),
          [author.codex, reviewer.codex, author.codex],
        )
      },
    )
  }
}

test('a renamed, archived author stays attributable and only its original message is acknowledged', async (t) => {
  const { p, author, reviewer, other, act, rename, delay, tool, starts } = fixture(t, 'bind')
  const call = await delay(
    () => act('message', { from: author.id, to: reviewer.id, kind: 'message', text: 'Check the guide' }),
    async () => {
      await rename(author, 'Writer')
      await act('archive', { id: author.id })
      await rename(other, 'Docs')
    },
  )
  const [message] = p.messages
  assert.match(call.input[0].text, /^Relay message from Writer .*Use relay_ack/)
  assert.doesNotMatch(groupText(call.additionalContext), /"name":"Writer"/)
  const reply = await tool('relay_send', { kind: 'message', to: 'Writer', text: 'Result' })
  assert.equal(reply.success, false)
  assert.equal((await tool('relay_ack', { id: message.id, result: 'Reviewed' })).success, true)
  assert.equal(message.state, 'acted')
  // The archived label is not a grant, even if the author returns mid-turn.
  await act('restore', { id: author.id })
  for (const to of ['Writer', author.id]) {
    const response = await tool('relay_send', { kind: 'message', to, text: 'Update' })
    assert.equal(response.success, false)
  }
  assert.equal(p.messages.length, 1)
  assert.deepEqual(
    starts.map((x) => x.threadId),
    [reviewer.codex],
  )
})

test('a human question still receives only a local answer across a rename', async (t) => {
  const { p, author, reviewer, act, rename, delay, finish, starts } = fixture(t, 'observeCheckout')
  const call = await delay(
    () => act('message', { to: reviewer.id, kind: 'question', text: 'Ready?' }),
    () => rename(author, 'Writer'),
  )
  assert.match(call.input[0].text, /^Relay question from You .*Use relay_ack/)
  await finish(reviewer, 'Ready.')
  assert.equal(p.messages.length, 1)
  assert.equal(p.messages[0].result, 'Ready.')
  assert.equal(p.messages[0].state, 'acted')
  assert.deepEqual(
    starts.map((x) => x.threadId),
    [reviewer.codex],
  )
})

for (const when of ['before', 'during']) {
  test('an archived name reused ' + when + ' binding cannot address the replacement', async (t) => {
    const { p, author, reviewer, other, act, rename, delay, tool, starts } = fixture(t, 'bind')
    const send = () =>
      act('message', { from: author.id, to: reviewer.id, kind: 'message', text: 'Check guide' })
    const reuse = async () => {
      await act('archive', { id: author.id })
      await rename(other, 'DOCS')
    }
    let call
    if (when === 'before') {
      await act('pauseWorker', { worker: reviewer.id, paused: true, expectedRevision: 0 })
      await send()
      await reuse()
      await act('pauseWorker', { worker: reviewer.id, paused: false, expectedRevision: 1 })
      call = starts[0]
    } else call = await delay(send, reuse)
    assert.match(call.input[0].text, /^Relay message from Docs .*Use relay_ack/)
    const sendByName = () => tool('relay_send', { kind: 'message', to: 'Docs', text: 'Private reply' })
    assert.equal((await sendByName()).success, false)
    const team = await tool('relay_team', { rosterOnly: true })
    const { team: roster } = JSON.parse(team.contentItems[0].text)
    assert.equal(roster.find((w) => w.name === 'DOCS').id, other.id)
    assert.ok(!roster.some((w) => w.id === author.id))
    assert.equal((await sendByName()).success, false)
    assert.equal((await tool('relay_ack', { id: p.messages[0].id, result: 'OK' })).success, true)
    assert.equal(p.messages.length, 1)
    assert.deepEqual(
      starts.map((x) => x.threadId),
      [reviewer.codex],
    )
  })
}

test('a deferred finding cannot bind its archived sender’s name to a replacement', async (t) => {
  const { p, author, reviewer, other, act, rename, tool, starts } = fixture(t, 'bind')
  await act('message', {
    from: author.id,
    to: reviewer.id,
    kind: 'message',
    text: 'Check migration guide',
    defer: true,
  })
  await act('archive', { id: author.id })
  await rename(other, 'Docs')
  assert.equal(starts.length, 0)
  await act('task', { worker: reviewer.id, title: 'Review release' })
  assert.equal(starts.length, 1)
  const [deferred] = JSON.parse(groupText(starts[0].additionalContext, 'relayDeferred'))
  assert.equal(deferred.from, 'Docs')
  assert.equal(deferred.id, p.messages[0].id)
  const send = () => tool('relay_send', { kind: 'message', to: 'Docs', text: 'Follow up', defer: true })
  assert.equal((await send()).success, false)
  assert.equal((await tool('relay_team', { rosterOnly: true })).success, true)
  assert.equal((await send()).success, false)
  assert.equal(p.messages.length, 1)
  assert.equal(starts.length, 1)
})
