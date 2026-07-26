import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { questionSource } from '../server/message-source.mjs'
import { Store, makeProject, id } from '../server/store.mjs'

// An imported worker asks for a decision in its final line. The developer
// has also asked two peers for input on the same active assignment.
async function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const p = makeProject('Sequences', '/fixture', 'main')
  p.workers = ['Lead', 'API', 'Web', 'Docs'].map((name) => ({
    id: name,
    name,
    codex: name,
    imported: name === 'Lead',
    chat: [],
  }))
  db.save(p)
  const starts = []
  let client, c
  const boot = () => {
    client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, params) => {
      if (method !== 'turn/start') return {}
      starts.push(params.threadId)
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, { observeCheckout: () => ({ branch: 'main', dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
  }
  boot()
  const view = () => c.snapshot().projects[0]
  const worker = (name) => view().workers.find((w) => w.id === name)
  const act = async (type, params) => {
    const result = await c.action({ type, project: p.id, key: id(), ...params })
    await flush()
    return result
  }
  const finish = async (threadId, text) => {
    const turnId = worker(threadId).run.turn
    client.emit('event', {
      method: 'item/completed',
      params: { threadId, turnId, item: { type: 'agentMessage', phase: 'final_answer', id: id(), text } },
    })
    client.emit('event', {
      method: 'turn/completed',
      params: { threadId, turn: { id: turnId, status: 'completed' } },
    })
    await flush()
  }
  const assignment = await act('task', { worker: 'Lead', title: 'Design a contract', review: true })
  await act('task', { worker: 'Docs', title: 'Document the contract', deps: [assignment] })
  for (const to of ['API', 'Web'])
    await act('message', {
      from: 'Lead',
      to,
      kind: 'question',
      text: 'Which format do you support?',
      expectedSource: questionSource(view(), 'Lead'),
    })
  const command = {
    tool: 'relay_decide',
    arguments: { question: 'Should we version the contract?', reason: 'Compatibility' },
  }
  await finish('Lead', 'RELAY_' + worker('Lead').run.key + ' ' + JSON.stringify(command))
  const decision = view().issues.find((i) => i.kind === 'question')
  const reply = { key: id(), id: decision.id, answer: 'Version the contract' }
  const decide = () => act('resolve', reply)
  return { starts, view, finish, worker, boot, act, decide, assignment }
}

for (const order of ['decision first', 'one answer first', 'restart while waiting', 'both answers first'])
  test('an imported decision and two peer replies need one paid continuation — ' + order, async (t) => {
    const f = await fixture(t)
    if (order === 'decision first') await f.decide()
    await f.finish('API', 'Use JSON')
    if (order === 'both answers first') await f.finish('Web', 'JSON works')
    if (order === 'restart while waiting') f.boot()
    await f.decide()
    await f.decide()
    if (order !== 'both answers first') {
      assert.deepEqual(f.starts, ['Lead', 'API', 'Web'])
      assert.equal(f.view().tasks[0].status, 'waiting')
      assert.equal(f.view().messages.find((m) => m.replyTo).state, 'sent')
      if (order === 'restart while waiting') {
        const retry = f.view().issues.find((i) => !i.closed && i.worker === 'Web')
        await f.act('resolve', { id: retry.id, answer: 'Resume' })
      }
      await f.finish('Web', 'JSON works')
    }
    const task = f.view().tasks[0]
    assert.equal(task.attempts.length, 2)
    const replies = f.view().messages.filter((m) => m.resume === f.assignment)
    assert.equal(replies.length, 2)
    assert.deepEqual(new Set(task.attempts[1].deliveries), new Set(replies.map((m) => m.id)))
    assert.ok(replies.every((m) => m.state === 'received' && m.attempt === task.attempts[1].id))
    assert.equal(f.view().notes.length, 1)
    assert.deepEqual(task.attempts[1].decisionRefs, [{ id: f.view().notes[0].id, revision: 1 }])
    await f.finish('Lead', 'Versioned JSON contract')
    assert.equal(f.worker('Docs').run, undefined)
    const review = f.view().issues.find((i) => i.kind === 'review')
    await f.act('resolve', { id: review.id, answer: 'Accept result' })
    assert.equal(f.starts.at(-1), 'Docs')
    assert.equal(f.starts.filter((x) => x === 'Lead').length, 2)
  })
