import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const title = 'Which API version?'
const answer = 'Ship v2'

async function grouped(t, reply) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Threads', '/fixture', 'main')
  p.paused = true
  for (const worker of ['API', 'Client']) {
    const task = id()
    p.workers.push({ id: worker, name: worker, codex: worker, chat: [] })
    p.tasks.push({ id: task, title: 'Build ' + worker, worker, status: 'blocked', deps: [] })
    p.issues.push({ id: id(), worker, task, kind: 'question', title, at: Date.now() })
  }
  db.save(p)
  const start = () => {
    const client = new EventEmitter()
    client.history = async (thread) => [
      {
        id: 'turn-' + thread,
        startedAt: 1,
        items: [{ id: 'result-' + thread, type: 'agentMessage', text: reply }],
      },
    ]
    return new Coordinator(db, client)
  }
  const c = start()
  const ids = p.issues.map((i) => i.id)
  await c.action({ type: 'resolveGroup', project: p.id, key: id(), ids, title, answer })
  const [note] = c.projects[0].notes
  assert.deepEqual(
    note.sources.map((s) => s.issue),
    ids,
  )
  const sync = async (coordinator) => {
    for (const w of p.workers) await coordinator.action({ type: 'sync', project: p.id, key: id(), id: w.id })
    return db.load()[0]
  }
  return { c, start, sync, note }
}

test('thread sync and restart retain every local source of a grouped decision exactly once', async (t) => {
  const { c, start, sync, note } = await grouped(t, title)
  const [first, second] = c.projects[0].workers
  // Identical item IDs can appear in different threads. Only the thread
  // referenced by the source should retain an otherwise unreported item.
  first.chat.push({ ...second.chat[0] })
  for (const saved of [await sync(c), await sync(start())]) {
    assert.deepEqual(saved.notes, [note])
    for (const { worker, source, issue } of note.sources) {
      const { chat } = saved.workers.find((w) => w.id === worker)
      assert.deepEqual(
        chat.map((m) => m.id),
        ['result-' + worker, source],
      )
      assert.equal(chat[1].role, 'user')
      assert.equal(chat[1].text, saved.issues.find((i) => i.id === issue).closed)
    }
  }
})

test('an agent echoing a grouped answer has a separate message and author after sync', async (t) => {
  const { c, sync, note } = await grouped(t, answer)
  const saved = await sync(c)
  for (const { worker, source } of note.sources) {
    const { chat } = saved.workers.find((w) => w.id === worker)
    assert.deepEqual(
      chat.map((m) => [m.id, m.role, m.text]),
      [
        ['result-' + worker, 'agent', answer],
        [source, 'user', answer],
      ],
    )
  }
})

test('single-source bookmarks and peer receipt IDs survive history reconciliation without duplicates', async (t) => {
  const { c, sync, note } = await grouped(t, title)
  const p = c.projects[0]
  const [w] = p.workers
  const decision = w.chat.find((m) => m.id === note.source)
  const bookmark = { id: id(), at: 100, role: 'agent', text: 'Local finding' }
  const peer = { id: id(), at: 200, role: 'peer', text: 'Check the schema' }
  w.chat.push(bookmark, peer)
  p.notes.unshift({ id: id(), worker: w.id, source: bookmark.id, text: bookmark.text })
  c.client.history = async (thread) => {
    if (thread !== w.codex) return []
    const items = [peer, decision].map((m) => ({
      id: id(),
      type: 'userMessage',
      content: [{ type: 'text', text: m.text }],
    }))
    return [{ id: 'turn', items }]
  }
  const [saved] = (await sync(c)).workers
  assert.deepEqual(saved.chat, [bookmark, peer, decision])
})
