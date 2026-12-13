import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { conversation, reconcileChat } from '../server/conversation.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const body = 'Guide\n\n' + formatMoveNote({ remaining: 'Verify the response table.' })
const user = (id, text = body, clientId) => ({
  type: 'userMessage',
  id,
  clientId,
  content: [{ type: 'text', text }],
})
const answer = (id) => ({ type: 'agentMessage', id, phase: 'final_answer', text: 'Done' })
const turns = (...items) =>
  items.map((item, i) => ({ id: 'turn-' + i, status: 'completed', startedAt: i + 1, items: [item] }))
const invalid = /message ID/i

test('import and sync reject ambiguous history before saving and preserve valid continuation IDs across restart', async (t) => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'relay-chat-')))
  let db
  t.after(() => {
    db?.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  let history = turns(user(undefined, 'Prior'), user(undefined))
  const client = Object.assign(new EventEmitter(), {
    online: true,
    signedIn: true,
    async rpc(method, { threadId }) {
      assert.equal(method, 'thread/read')
      return { thread: { id: threadId, cwd, status: { type: 'idle' } } }
    },
    async history() {
      return structuredClone(history)
    },
  })
  function boot() {
    const fresh = !db
    db?.close()
    db = new Store(join(cwd, 'relay.sqlite'))
    if (fresh) db.save(makeProject('Fixture', cwd, 'main'))
    const c = new Coordinator(db, client)
    const [p] = c.projects
    const act = (type, data) => c.action({ key: id(), project: p.id, type, ...data })
    return { p, act }
  }
  let f = boot()
  const add = () => f.act('worker', { name: 'Review', role: 'Editor', importId: 'source' })
  await assert.rejects(add(), invalid)
  assert.deepEqual(f.p.workers, [])
  assert.deepEqual(db.load()[0].workers, [])
  const valid = turns(
    user('native', 'Prior', null),
    user('message', body, 'client'),
    user(undefined, body, 'other'),
    answer('reply'),
  )
  history = valid
  const worker = await add()
  const sync = () => f.act('sync', { id: worker })
  const original = structuredClone(f.p.workers[0].chat)
  assert.deepEqual(
    original.map((r) => [r.id, r.role, r.text]),
    [
      ['native', 'user', 'Prior'],
      ['client', 'user', body],
      ['other', 'user', body],
      ['reply', 'agent', 'Done'],
    ],
  )
  assert.deepEqual(
    original.filter((r) => r.completedReply).map((r) => r.id),
    ['reply'],
  )
  await sync()
  for (const broken of [
    turns(user(undefined), user(undefined, 'Prior')),
    turns(user('u', body, 'client'), answer('client')),
    turns(answer('native')),
    turns(user('reply')),
  ]) {
    history = broken
    await assert.rejects(sync(), invalid)
    assert.deepEqual(f.p.workers[0].chat, original)
    assert.deepEqual(db.load()[0].workers[0].chat, original)
  }
  f = boot()
  history = valid
  await sync()
  assert.deepEqual(f.p.workers[0].chat, original)
  assert.deepEqual(db.load()[0].workers[0].chat, original)
})

test('missing or malformed keys never create a citable answer or alias two visible rows', () => {
  for (const key of [undefined, null, '', '  ', 'a\0b', '\ud800', 42, {}, 'x'.repeat(513)]) {
    assert.throws(() => conversation(turns({ ...answer(key), clientId: 'only-user' })), invalid)
    assert.throws(() => conversation(turns(user(key))), invalid)
    if (key != null) assert.throws(() => conversation(turns(user('fallback', body, key))), invalid)
  }
  for (const items of [
    [user('same'), user('same')],
    [user('a', body, 'same'), user('b', body, 'same')],
    [answer('same'), answer('same')],
    [user('same', body, 'client'), answer('same')],
  ]) {
    assert.throws(() => conversation(turns(...items)), invalid)
  }
  const local = conversation(turns(user('prior')))
  assert.throws(() => reconcileChat({ tasks: [], notes: [] }, { chat: [...local, ...local] }, local), invalid)
})

test('only the matching peer input retains peer authorship when Codex reports a user message', () => {
  const project = { tasks: [], notes: [] }
  const peer = { id: 'peer', role: 'peer', text: 'Check the API', at: 1 }
  const worker = { chat: [peer] }
  const sync = (item) => reconcileChat(project, worker, conversation(turns(item)))
  assert.deepEqual(sync(user('peer', peer.text, 'peer')), [peer])
  assert.throws(() => sync(user('peer', 'A different message')), invalid)
  assert.throws(() => sync(answer('peer')), invalid)
})

test('provider validation preserves distinct local request keys on peer receipts', () => {
  const project = { tasks: [], notes: [] }
  const chat = ['build report', 'x'.repeat(513)].map((id, i) => ({
    id,
    role: 'peer',
    text: 'Receipt ' + i,
    at: i,
  }))
  const messages = conversation(turns(...chat.map(({ text }, i) => user('input-' + i, text))))
  assert.deepEqual(reconcileChat(project, { chat }, messages), chat)
  for (const extra of [{ ...chat[0] }, { ...chat[1], id: ' ' }])
    assert.throws(() => reconcileChat(project, { chat: [...chat, extra] }, messages), invalid)
})
