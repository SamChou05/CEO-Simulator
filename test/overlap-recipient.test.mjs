import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

async function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Overlap', '/fixture', 'main')
  // A different live agent's display name matches the saved peer ID.
  project.workers = [
    { id: 'editor', name: 'Editor', codex: 'current', chat: [] },
    { id: 'alias', name: 'peer', codex: 'namesake', chat: [] },
    { id: 'peer', name: 'Builder', codex: 'other', chat: [] },
  ]
  store.save(project)
  const starts = []
  const steers = []
  const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
  client.rpc = async (method, params) => {
    if (method === 'turn/start') {
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    if (method === 'turn/steer') steers.push(params)
    return {}
  }
  const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
  c.bind = async () => {}
  const [p] = c.projects
  for (const [worker, files] of [
    ['editor', 'docs'],
    ['peer', 'src/api/'],
  ]) {
    await c.action({ type: 'task', project: p.id, key: id(), worker, files, title: 'Work on ' + files })
    await flush()
  }
  const [editor, alias, peer] = p.workers
  const edit = async (path = '/fixture/src/api/file.ts') => {
    c.onEvent({
      method: 'item/started',
      params: {
        threadId: editor.codex,
        turnId: editor.run.turn,
        item: { type: 'fileChange', id: id(), changes: [{ path, diff: '+x' }] },
      },
    })
    await flush()
  }
  t.after(() => {
    assert.deepEqual(starts, ['current', 'other'])
    assert.deepEqual(alias.chat, [])
  })
  return { c, p, peer, editor, steers, edit }
}

test('overlapping edits alert both live threads once by ID', async (t) => {
  const { p, peer, editor, steers, edit } = await fixture(t)
  await edit()
  await edit()
  assert.equal(p.messages.length, 1)
  const [message] = p.messages
  assert.equal(message.from, editor.id)
  assert.equal(message.to, peer.id)
  assert.equal(message.state, 'received')
  assert.deepEqual(steers.map((s) => s.threadId).sort(), ['current', 'other'])
})

for (const invalid of ['duplicate', 'archived duplicate', 'missing', 'archiving', 'archived', 'claude']) {
  test('overlap stays local with no misdirected send · ' + invalid, async (t) => {
    const { c, p, peer, editor, steers, edit } = await fixture(t)
    if (invalid === 'missing') p.workers.pop()
    if (invalid.endsWith('duplicate'))
      p.workers.unshift({
        ...peer,
        name: 'Wrong agent',
        codex: 'copy',
        run: null,
        archived: invalid === 'archived duplicate',
      })
    if (invalid === 'archived') peer.archived = true
    if (invalid === 'archiving') c.archiving.add(peer)
    if (invalid === 'claude') peer.provider = 'claude'
    await edit('/fixture/src/api2/file.ts')
    assert.deepEqual(steers, [])
    await edit()
    await edit()
    assert.deepEqual(p.messages, [])
    assert.deepEqual(
      steers.map((s) => s.threadId),
      ['current'],
    )
    const warnings = p.events.filter(
      (e) => e.kind === 'warning' && e.worker === editor.id && e.ref === editor.run.task,
    )
    assert.equal(warnings.length, 1)
    assert.match(warnings[0].text, /src\/api/)
    assert.doesNotMatch(warnings[0].text, /Wrong agent|You/)
    assert.equal(steers[0].input[0].text, warnings[0].text)
    assert.equal(steers[0].expectedTurnId, editor.run.turn)
  })
}

test('an unexpected send failure on a verified overlap is still surfaced', async (t) => {
  const { c, edit } = await fixture(t)
  const failure = new Error('send failed')
  c.post = () => {
    throw failure
  }
  await assert.rejects(edit(), failure)
})
