import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t, { imported, lead, delivery, collision, duplicate } = {}) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Peer roster', '/fixture', 'main')
  seed.workers = [
    { id: 'author', name: 'Ari', imported, lead },
    { id: 'original', name: 'Docs' },
    { id: collision ? 'Docs' : 'other', name: duplicate ? 'DOCS' : 'Tests' },
  ].map((w) => ({ ...w, role: 'Developer', codex: 'thread-' + w.id, chat: [] }))
  db.save(seed)
  const starts = []
  const replies = new Map()
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    answer: (request, result) => replies.set(request, result),
    async rpc(method, args) {
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      starts.push(args.threadId)
      return { turn: { id: id() } }
    },
  })
  const c = new Coordinator(db, client, undefined, {
    observeCheckout: () => ({ branch: 'main', dirty: false }),
  })
  c.bind = async () => {}
  const [p] = c.projects
  const [w] = p.workers
  async function act(type, fields) {
    const result = await c.action({ type, project: p.id, key: id(), ...fields })
    await flush()
    return result
  }
  if (delivery) await act('message', { to: w.id, kind: 'message', text: 'Investigate' })
  else await act('task', { worker: w.id, title: 'Check release' })
  assert.ok(w.run.turn)
  async function tool(tool, args, callId = id()) {
    const request = id()
    await c.onRequest({
      id: request,
      method: 'item/tool/call',
      params: { tool, arguments: args, threadId: w.codex, turnId: w.run.turn, callId },
    })
    await flush()
    return replies.get(request)
  }
  const rename = (id, name) => act('editWorker', { id, name, role: 'Developer' })
  const send = (to, callId) =>
    tool('relay_send', { kind: 'message', to, text: 'Private draft', defer: true }, callId)
  return { p, w, c, db, client, act, rename, send, tool, starts }
}

function stale(response) {
  assert.equal(response.success, false)
  assert.match(response.contentItems[0].text, /relay_team/)
}

for (const mode of ['assignment', 'lead', 'delivery']) {
  test('peer name reuse requires a stable ID even after concurrent team refresh · ' + mode, async (t) => {
    const { w, db, p, rename, send, tool, client, starts } = await fixture(t, {
      lead: mode === 'lead',
      delivery: mode === 'delivery',
    })
    const accepted = await send('Docs', 'original-send')
    assert.equal(accepted.success, true)
    await rename('original', 'Writer')
    await rename('other', 'DOCS')
    const before = db.load()
    assert.deepEqual(await send('Docs', 'original-send'), accepted)
    stale(await send('docs'))
    stale(await send('Writer'))
    stale(await send('Unknown'))
    assert.equal((await tool('relay_team', { rosterOnly: 1 })).success, false)
    stale(await send('Docs'))
    const answer = client.answer
    client.answer = () => {
      throw Error('Codex is offline')
    }
    assert.equal(await tool('relay_team', {}), undefined)
    client.answer = answer
    stale(await send('Docs'))
    assert.deepEqual(db.load(), before)
    // A tool reply on the wire is no guarantee that a parallel send used it.
    const [refresh, delayed] = await Promise.all([
      tool('relay_team', mode === 'lead' ? {} : { rosterOnly: true }),
      send('Docs'),
    ])
    assert.equal(refresh.success, true)
    stale(delayed)
    const current = JSON.parse(refresh.contentItems[0].text).team
    assert.equal(current.find((worker) => worker.name === 'DOCS').id, 'other')
    stale(await send('Docs'))
    assert.equal((await send('other')).success, true)
    assert.deepEqual(
      p.messages.filter((m) => m.from === w.id).map((m) => m.to),
      ['other', 'original'],
    )
    assert.deepEqual(starts, [w.codex])
  })
}

test('an ambiguous name requires an exact ID even after a roster refresh', async (t) => {
  const { p, rename, send, tool } = await fixture(t, { duplicate: true })
  await rename('other', 'Tests')
  stale(await send('Docs'))
  assert.deepEqual(p.messages, [])
  assert.equal((await tool('relay_team', { rosterOnly: true })).success, true)
  stale(await send('Docs'))
  assert.equal((await send('original')).success, true)
  assert.equal(p.messages[0].to, 'original')
})

test('a refreshed roster cannot reassign a name after an intervening gap', async (t) => {
  const { p, rename, send, tool, starts, w } = await fixture(t)
  const refresh = async () =>
    JSON.parse((await tool('relay_team', { rosterOnly: true })).contentItems[0].text).team
  assert.ok((await refresh()).every((row) => !('id' in row)))
  await rename('original', 'Writer')
  await refresh()
  await rename('other', 'Docs')
  await refresh()
  await refresh()
  stale(await send('Docs'))
  assert.deepEqual(p.messages, [])
  assert.equal((await send('Writer')).success, true)
  assert.equal(p.messages[0].to, 'original')
  assert.deepEqual(starts, [w.codex])
})

test('a name colliding with a different ID cannot redirect a tool, while user actions keep exact IDs', async (t) => {
  const { act, send, tool, p } = await fixture(t, { collision: true })
  assert.equal((await send('Docs')).success, false)
  await tool('relay_team', {})
  assert.equal((await send('Docs')).success, false)
  assert.deepEqual(p.messages, [])
  await act('message', { to: 'Docs', kind: 'message', text: 'User selection', defer: true })
  assert.equal(p.messages[0].to, 'Docs')
  assert.equal((await send('original')).success, true)
  assert.equal(p.messages[0].to, 'original')
})

async function finishImportedSend(c, p, w) {
  w.run.output =
    'RELAY_' +
    w.run.key +
    ' ' +
    JSON.stringify({ tool: 'relay_send', arguments: { kind: 'message', to: 'Docs', text: 'Private draft' } })
  await c.finish(p, w, { id: w.run.turn, status: 'completed' })
  await flush()
}

for (const [name, role] of [
  ['Docs', 'Writer'],
  ['DOCS', 'Developer'],
]) {
  test('an imported send keeps the same peer after a profile edit · ' + name + ' ' + role, async (t) => {
    const { p, w, c, act, starts } = await fixture(t, { imported: true })
    await act('editWorker', { id: 'original', name, role })
    await finishImportedSend(c, p, w)
    assert.equal(p.tasks[0].status, 'completed')
    assert.deepEqual(
      p.messages.map((m) => m.to),
      ['original'],
    )
    assert.deepEqual(starts, [w.codex, 'thread-original'])
  })
}

test('a changed role requires delegation review but preserves peer identity', async (t) => {
  const { p, act, send, tool } = await fixture(t, { lead: true })
  await act('editWorker', { id: 'original', name: 'Docs', role: 'Writer' })
  stale(await tool('relay_delegate', { to: 'Docs', goal: 'Review' }))
  assert.equal((await send('Docs')).success, true)
  assert.equal(p.messages[0].to, 'original')
  assert.equal(p.tasks.length, 1)
})

test('an imported final-line send cannot use an old name for a new agent', async (t) => {
  const { p, w, c, rename, starts } = await fixture(t, { imported: true })
  await rename('original', 'Writer')
  await rename('other', 'Docs')
  await finishImportedSend(c, p, w)
  assert.equal(p.messages.length, 0)
  assert.deepEqual(starts, [w.codex])
  assert.equal(p.tasks[0].status, 'failed')
  assert.match(p.issues[0].reason, /recipient/i)
})

test('an agent joining mid-turn needs a roster refresh before a new send', async (t) => {
  const { w, act, send, tool, p, starts } = await fixture(t)
  const next = await act('worker', { name: 'Reviewer', role: 'Review' })
  stale(await send('Reviewer'))
  assert.deepEqual(p.messages, [])
  assert.equal((await tool('relay_team', { rosterOnly: true })).success, true)
  assert.equal((await send('Reviewer')).success, true)
  assert.equal(p.messages[0].to, next)
  assert.deepEqual(starts, [w.codex])
})

test('an automatic answer stays bound to the original asker after name reuse', async (t) => {
  const { c, p, w, tool, rename, starts } = await fixture(t)
  assert.equal(
    (await tool('relay_send', { to: 'Docs', kind: 'question', text: 'Which endpoint?' })).success,
    true,
  )
  const [question] = p.messages
  const peer = p.workers.find((x) => x.id === question.to)
  const finish = async (worker, text) => {
    worker.run.output = text
    await c.finish(p, worker, { id: worker.run.turn, status: 'completed' })
    await flush()
  }
  await finish(w, 'Waiting for Docs.')
  await rename(w.id, 'Author')
  await rename('other', 'Ari')
  await finish(peer, '/login')
  const [answer] = p.messages
  assert.equal(answer.replyTo, question.id)
  assert.equal(answer.to, w.id)
  assert.deepEqual(starts, [w.codex, peer.codex, w.codex])
})
