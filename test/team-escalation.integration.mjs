import assert from 'node:assert/strict'
import test from 'node:test'
import { Coordinator } from '../server/coordinator.mjs'
import { Store, makeProject, id } from '../server/store.mjs'
import { isolated, tool, until } from './helpers/codex-loopback.mjs'

test(
  'a lead can see who needs an Inbox answer without seeing the private question',
  { timeout: 20000 },
  async (t) => {
    const secret = 'How many labels fit on one sheet?'
    const answer = 'Use 8 labels per sheet.'
    const release = Promise.withResolvers()
    const roster = () => tool('relay_team', { rosterOnly: true })
    const { root, c, requests } = await isolated(t, (body, n) => {
      if (n === 1) return tool('relay_send', { to: 'Print', kind: 'question', text: secret })
      if (n === 2) return 'Waiting for the sheet size.'
      if (n === 3) return '' // The specialist finished without answering.
      if (n === 4) return roster()
      if (n === 5) return release.promise
      if (n === 6) return 'Ready.'
      if (n === 7) {
        assert.ok(JSON.stringify(body.input.at(-1)).includes(answer))
        return '4 sheets.'
      }
      throw Error('Unexpected provider request')
    })
    const starts = []
    c.on('event', ({ method, params }) => {
      if (method === 'turn/started') starts.push(params.threadId)
    })
    const db = new Store(':memory:')
    t.after(() => db.close())
    db.save(makeProject('Labels', root, 'main'))
    const relay = new Coordinator(db, c)
    const [p] = relay.projects
    const act = (type, fields) => relay.action({ key: id(), project: p.id, type, ...fields })
    // Keep the roster check and reply in a deterministic order.
    await act('workspaceCapacity', { limit: 1, expectedRevision: 0 })
    const from = await act('worker', { name: 'Ship', role: 'Shipping' })
    const to = await act('worker', { name: 'Print', role: 'Printing' })
    const lead = await act('worker', { name: 'Lead', role: 'Manager', lead: true })
    const task = await act('task', { worker: from, title: 'Print 32 labels. How many sheets?' })
    await until(() => p.issues.some((i) => i.peerQuestion), 'escalated peer question')
    const issue = relay
      .snapshot()
      .projects.find((x) => x.id === p.id)
      .issues.find((i) => i.peerQuestion)
    const captain = await act('task', { worker: lead, title: 'Check coordination' })
    await until(() => requests.length === 5, 'first roster')
    const response = (n) => JSON.parse(requests[n - 1].input.at(-1).output)
    const record = { id: issue.id, answer, expectedAnswerVersion: issue.answerVersion, key: id() }
    try {
      await act('resolve', record)
      await act('resolve', record)
    } finally {
      release.resolve(roster())
    }
    await until(() => p.tasks.every((t) => t.status === 'completed'), 'finished')
    assert.deepEqual(response(5).coordination.questions, [
      { from: 'Ship', to: 'Print', task, state: 'received', awaitingUser: true },
    ])
    assert.deepEqual(response(6).coordination.questions, [])
    for (const n of [5, 6]) {
      const data = JSON.stringify(response(n))
      for (const part of [secret, answer, issue.id, issue.message]) assert.ok(!data.includes(part))
    }
    assert.equal(p.tasks.find((t) => t.id === task).result, '4 sheets.')
    assert.equal(p.tasks.find((t) => t.id === captain).attempts.length, 1)
    assert.equal(p.messages.filter((m) => m.replyTo === issue.message).length, 1)
    assert.deepEqual(
      starts,
      [from, to, lead, from].map((id) => p.workers.find((w) => w.id === id).codex),
    )
    assert.equal(requests.length, 7)
  },
)
