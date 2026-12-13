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
  return { c, p, db, client, author, reviewer, other, act, rename, delay, tool, finish, starts, steers }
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
        assert.match(text, /relay_send to="author" kind=message replyTo=ID above/)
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

for (const scenario of ['name reused', 'duplicate names', 'new ID collision']) {
  test('explicit reply follows only the dispatched target · ' + scenario, async (t) => {
    const { c, p, db, author, reviewer, other, act, rename, tool, finish, starts } = fixture(t)
    if (scenario === 'duplicate names') other.name = 'DOCS'
    const task = await act('task', { worker: author.id, title: 'Check endpoint', files: 'api.ts' })
    const { message } = c.agent(p, author, 'relay_send', {
      kind: 'question',
      to: reviewer.id,
      text: 'Which endpoint?',
    })
    await flush()
    await finish(author, 'Waiting on review')
    const text = starts[1].input[0].text
    const [, replyTo, to] =
      /^Relay question from Docs \(ID ([^)]+)\).*?Explicit reply: relay_send to="([^"]+)"/.exec(text)
    assert.equal(replyTo, message)
    assert.equal(to, author.id)
    if (scenario === 'name reused') {
      await rename(author, 'Writer')
      await rename(other, 'Docs')
    }
    if (scenario === 'new ID collision') await rename(other, author.id.toUpperCase())
    const reply = { kind: 'message', to, replyTo, text: '/profile' }
    const result = await tool('relay_send', reply, 'response')
    await finish(reviewer, 'Status only')
    const saved = db.load()[0]
    const specialist = saved.workers.find((w) => w.id === reviewer.id)
    assert.deepEqual(
      specialist.chat.filter((m) => m.role === 'peer').map((m) => [m.id, m.text]),
      [[replyTo, text]],
    )
    assert.equal(other.run?.turn, undefined)
    if (scenario === 'new ID collision') {
      assert.equal(result.success, false)
      assert.match(result.contentItems[0].text, /Ambiguous recipient/)
      assert.equal(saved.messages.length, 1)
      assert.equal(saved.messages[0].state, 'received')
      assert.ok(saved.issues.some((i) => i.peerQuestion && i.message === message && !i.closed))
      assert.equal(starts.length, 2)
      return
    }
    assert.equal(result.success, true)
    assert.deepEqual(
      saved.messages.map((m) => [m.to, m.replyTo, m.resume, m.text]),
      [
        [author.id, message, task, '/profile'],
        [reviewer.id, undefined, undefined, 'Which endpoint?'],
      ],
    )
    assert.equal(author.run.task, task)
    assert.deepEqual(
      starts.map((s) => s.threadId),
      [author.codex, reviewer.codex, author.codex],
    )
  })
}

test('a rename before the start acknowledgement keeps one peer receipt on sync', async (t) => {
  const { p, c, author, reviewer, act, client, starts, finish, rename, db } = fixture(t)
  await act('task', { worker: author.id, title: 'Document API' })
  const gate = Promise.withResolvers()
  const rpc = client.rpc
  client.rpc = async (method, params) => {
    const value = await rpc(method, params)
    if (method === 'turn/start') await gate.promise
    return value
  }
  const { message } = c.agent(p, author, 'relay_send', {
    kind: 'question',
    to: reviewer.id,
    text: 'Which endpoint?',
  })
  await flush()
  const input = starts[1].input
  assert.ok(!reviewer.run.turn)
  await rename(author, 'Writer')
  gate.resolve()
  await flush()
  const turn = reviewer.run.turn
  await finish(author, 'Waiting for review')
  await finish(reviewer, '/profile')
  client.history = async () => [{ id: turn, items: [{ type: 'userMessage', id: id(), content: input }] }]
  await act('sync', { id: reviewer.id })
  const saved = db.load()[0].workers.find((w) => w.id === reviewer.id)
  assert.deepEqual(
    saved.chat
      .filter((row) => row.text.includes('Which endpoint?'))
      .map((row) => [row.role, row.id, row.text]),
    [['peer', message, input[0].text]],
  )
})

for (const mode of ['pinned ID conflict', 'later join', 'ordinary']) {
  test('steered questions respect the active turn roster · ' + mode, async (t) => {
    const { c, p, db, author, reviewer, other, act, rename, tool, finish, starts, steers } = fixture(t)
    if (mode === 'pinned ID conflict') await rename(other, author.id.toUpperCase())
    await act('task', { worker: reviewer.id, title: 'Review API', files: 'docs/' })
    if (mode === 'pinned ID conflict') await rename(other, 'Tests')
    let sender = author
    if (mode === 'later join') {
      const key = await act('worker', { name: 'Late', role: 'Developer' })
      sender = p.workers.find((w) => w.id === key)
      sender.codex = 'thread-late'
    }
    const task = await act('task', { worker: sender.id, title: 'Build API', files: 'api.ts' })
    const { message } = c.agent(p, sender, 'relay_send', {
      kind: 'question',
      to: reviewer.id,
      text: 'Which endpoint?',
    })
    await flush()
    await finish(sender, 'Waiting for review')
    const text = steers.shift().input[0].text
    assert.equal(
      db
        .load()[0]
        .workers.find((w) => w.id === reviewer.id)
        .chat.find((row) => row.id === message).text,
      text,
    )
    const send = (to) => tool('relay_send', { to, kind: 'message', replyTo: message, text: '/profile' })
    let to
    if (mode === 'later join') {
      assert.match(text, /relay_team/)
      assert.doesNotMatch(text, /relay_send to/)
      assert.equal((await send(sender.id)).success, false)
      assert.equal((await send(sender.name)).success, false)
      const roster = await tool('relay_team', { rosterOnly: true })
      const { team } = JSON.parse(roster.contentItems[0].text)
      to = team.find((w) => w.name === sender.name).id
      assert.equal(to, sender.id)
    } else if (mode === 'pinned ID conflict') {
      to = /relay_send to (\w+) with replyTo/.exec(text)?.[1]
      assert.equal(to, 'Docs')
    } else {
      to = /relay_send to="([^"]+)"/.exec(text)?.[1]
      assert.equal(to, author.id)
    }
    assert.equal((await send(to)).success, true)
    await finish(reviewer, 'Reviewed')
    assert.equal(p.messages.length, 2)
    const [answer] = p.messages
    assert.deepEqual([answer.to, answer.replyTo, answer.resume], [sender.id, message, task])
    assert.deepEqual(
      starts.map((x) => x.threadId),
      [reviewer.codex, sender.codex, sender.codex],
    )
  })
}
