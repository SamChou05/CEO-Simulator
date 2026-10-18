import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

test('an active lead sees a peer escalation only until the Inbox answer resumes the asker', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const seed = makeProject('Team', '/fixture', 'main')
  seed.workers = ['Lead', 'QA', 'API'].map((name) => ({
    id: 'agent-' + name,
    name,
    codex: name,
    lead: name === 'Lead',
    chat: [],
  }))
  store.save(seed)
  const starts = []
  const answers = new Map()
  function boot() {
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      answer: (request, result) => answers.set(request, result),
      async rpc(method, args) {
        if (method !== 'turn/start') return {}
        starts.push(args.threadId)
        return { turn: { id: id() } }
      },
    })
    const c = new Coordinator(store, client, undefined, { observeCheckout: () => ({ dirty: false }) })
    c.bind = async () => {}
    client.emit('ready')
    return c
  }

  const c = boot()
  const [p] = c.projects
  const [lead, asker, specialist] = p.workers
  for (const worker of p.workers) {
    await c.action({
      project: p.id,
      key: id(),
      type: 'task',
      worker: worker.id,
      title: 'Check ' + worker.name,
    })
    await flush()
  }
  const turnId = lead.run.turn
  const task = asker.run.task
  const text = 'Private endpoint question'
  c.agent(p, asker, 'relay_send', { kind: 'question', to: specialist.id, text })
  await flush()
  const [question] = p.messages
  assert.equal(question.state, 'received')
  async function team(rosterOnly = false) {
    const request = id()
    await c.onRequest({
      id: request,
      method: 'item/tool/call',
      params: {
        threadId: lead.codex,
        turnId,
        callId: id(),
        tool: 'relay_team',
        arguments: rosterOnly ? { rosterOnly } : {},
      },
    })
    await flush()
    const result = answers.get(request)
    assert.equal(result.success, true)
    return JSON.parse(result.contentItems[0].text)
  }

  const row = { from: asker.name, to: specialist.name, state: 'received', task }
  assert.deepEqual((await team()).coordination.questions, [row])
  for (const w of [asker, specialist]) {
    assert.ok(!p.issues.some((i) => i.message === question.id && i.peerQuestion))
    await c.finish(p, w, { id: w.run.turn, status: 'completed' })
    await flush()
  }
  const issue = c.snapshot().projects[0].issues.find((i) => i.peerQuestion && i.message === question.id)
  assert.ok(issue?.answerVersion)
  assert.equal(issue.worker, asker.id)
  assert.equal(issue.task, task)
  // Even a valid exchange cannot invite an answer while its state is
  // waiting for a durable write. The hold lives outside the project row.
  store.db.exec(`CREATE TEMP TRIGGER reject_save BEFORE INSERT ON projects
    BEGIN SELECT RAISE(ABORT, 'storage unavailable'); END`)
  c.runtimeWrites.commit(p, [], true)
  assert.ok(c.runtimeWrites.hold(p))
  assert.deepEqual(c.agent(p, lead, 'relay_team', { rosterOnly: true }).coordination.questions, [row])
  store.db.exec('DROP TRIGGER reject_save')
  assert.equal(c.runtimeWrites.retry(p), true)
  const reports = [await team(), await team(true)]
  for (const report of reports) {
    const output = JSON.stringify(report)
    for (const secret of [text, issue.id, question.id, issue.answerVersion])
      assert.ok(!output.includes(secret))
  }
  assert.equal(reports[1].brief, undefined)
  assert.deepEqual(starts, ['Lead', 'QA', 'API'])

  const resolve = {
    type: 'resolve',
    project: p.id,
    key: id(),
    id: issue.id,
    expectedAnswerVersion: issue.answerVersion,
    answer: 'Use v2',
  }
  await c.action(resolve)
  await flush()
  assert.equal(asker.run.task, task)
  assert.deepEqual((await team()).coordination.questions, [])
  assert.deepEqual((await team(true)).coordination.questions, [])
  await c.action(resolve)
  const restarted = boot()
  await restarted.action(resolve)
  await flush()
  const [saved] = store.load()
  assert.deepEqual(starts, ['Lead', 'QA', 'API', 'QA'])
  const replies = saved.messages.filter((m) => m.replyTo === question.id)
  assert.equal(replies.length, 1)
  assert.equal(replies[0].resume, task)
  assert.equal(replies[0].state, 'received')
  assert.equal(saved.notes.filter((n) => n.issue === issue.id).length, 1)

  const escalated = [{ ...row, awaitingUser: true }]
  assert.deepEqual(
    reports.map((r) => r.coordination.questions),
    [escalated, escalated],
  )
})
