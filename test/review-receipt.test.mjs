import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { checkReview, reviewReceipt } from '../server/project-notes.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const pin = (id, revision = 1) => ({ id, revision })
const accept = (issue) => ({ id: issue.id, answer: 'Accept result', reviewChanges: issue.reviewChanges })

function fixture(t) {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const project = makeProject('Review', '/fixture', 'main')
  project.workers = [{ id: 'agent', codex: 'thread', name: 'Agent', chat: [] }]
  store.save(project)
  const starts = []
  let c, revision
  function restart() {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      assert.equal(method, 'turn/start')
      starts.push(args)
      return { turn: { id: id() } }
    }
    c = new Coordinator(store, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false, revision }),
    })
    c.bind = async () => {}
    client.emit('ready')
  }
  restart()
  const snapshot = () => c.snapshot().projects[0]
  const act = async (type, args) => {
    const result = await c.action({ type, project: project.id, key: id(), ...args })
    await flush()
    return result
  }
  return {
    restart,
    snapshot,
    starts,
    act,
    note: (text) => act('note', { text, decision: true }),
    assign: (decisionRefs = []) =>
      act('task', { title: 'Update API', worker: 'agent', review: true, decisionRefs }),
    review: () => snapshot().issues.find((i) => i.kind === 'review' && !i.closed),
    async finish(result, head) {
      const [p] = c.projects
      const [w] = p.workers
      revision = head
      w.run.output = result
      await c.finish(p, w, { id: w.run.turn, status: 'completed' })
      await flush()
    },
  }
}

test('acceptance preserves the reviewed versions and exact result attempt after later edits and replay', async (t) => {
  const f = fixture(t)
  const api = await f.note('API v1')
  const auth = await f.note('Keep authentication')
  const pins = [pin(api), pin(auth)]
  const task = await f.assign(pins)
  const revision = 'a'.repeat(40)
  await f.finish('Endpoint ready', revision)
  await f.act('note', { id: api, expectedRevision: 1, text: 'API v2' })
  const issue = f.review()
  assert.deepEqual(issue.reviewChanges, [pin(api, 2)])
  await assert.rejects(f.act('resolve', { ...accept(issue), reviewChanges: [] }), /decision changed/)
  assert.equal(f.review().acceptance, undefined)
  const request = {
    ...accept(issue),
    key: id(),
    reviewChanges: [{ ...pin(api, 2), reason: 'current', pinnedRevision: 2 }],
    acceptance: { at: 1, revision: 'fake', attempt: 'wrong', decisions: [] },
  }
  const before = Date.now()
  await f.act('resolve', request)
  const accepted = f.snapshot().issues.find((i) => i.id === issue.id)
  const receipt = structuredClone(accepted.acceptance)
  assert.ok(receipt.at >= before && receipt.at <= Date.now())
  const attempt = f.snapshot().tasks.find((t) => t.id === task).attempts[0]
  assert.deepEqual(receipt, {
    at: receipt.at,
    attempt: attempt.id,
    revision,
    decisions: [
      { id: api, pinnedRevision: 1, currentRevision: 2, reason: 'revised' },
      { id: auth, pinnedRevision: 1, currentRevision: 1, reason: 'current' },
    ],
  })
  assert.equal(accepted.result, 'Endpoint ready')
  assert.equal(accepted.closed, 'Accept result')
  await f.act('note', { id: api, expectedRevision: 2, text: 'API v3' })
  await f.act('deleteNote', { id: auth, expectedRevision: 1 })
  f.restart()
  await f.act('resolve', request)
  await assert.rejects(f.act('resolve', accept(issue)), /already resolved/)
  const saved = f.snapshot()
  assert.deepEqual(saved.issues.find((i) => i.id === issue.id).acceptance, receipt)
  const completed = saved.tasks.find((t) => t.id === task)
  assert.deepEqual(completed.decisionRefs, pins)
  assert.deepEqual(completed.attempts[0].decisionRefs, pins)
  assert.equal(saved.notes.find((n) => n.id === api).history[1].text, 'API v2')
  assert.equal(f.starts.length, 1)
})

test('withdrawal invalidates an earlier confirmation and the receipt identifies the withdrawal revision', async (t) => {
  const f = fixture(t)
  const api = await f.note('API v1')
  await f.assign([pin(api)])
  await f.act('note', { id: api, expectedRevision: 1, text: 'API v2' })
  await f.finish('Endpoint ready')
  const stale = accept(f.review())
  await f.act('deleteNote', { id: api, expectedRevision: 2 })
  await assert.rejects(f.act('resolve', stale), /decision changed/)
  assert.equal(f.review().acceptance, undefined)
  assert.deepEqual(f.review().reviewChanges, [pin(api, 3)])
  await f.act('resolve', accept(f.review()))
  const saved = f.snapshot()
  const receipt = saved.issues.find((i) => i.id === stale.id).acceptance
  assert.equal(receipt.attempt, saved.tasks[0].attempts[0].id)
  assert.ok(!('revision' in receipt))
  assert.deepEqual(receipt.decisions, [
    { id: api, pinnedRevision: 1, currentRevision: 3, reason: 'withdrawn' },
  ])
})

test('requesting a revision closes the first review without accepting it or borrowing its checkout', async (t) => {
  const f = fixture(t)
  await f.assign()
  await f.finish('First result', 'b'.repeat(40))
  const first = f.review()
  await f.act('resolve', { id: first.id, answer: 'Add coverage', revise: true })
  await f.finish('Updated result')
  const second = f.review()
  assert.notEqual(second.id, first.id)
  await assert.rejects(f.act('resolve', accept(first)), /already resolved/)
  await f.act('resolve', accept(second))
  f.restart()
  const saved = f.snapshot()
  assert.equal(saved.issues.find((i) => i.id === first.id).acceptance, undefined)
  const accepted = saved.issues.find((i) => i.id === second.id)
  assert.equal(accepted.result, 'Updated result')
  assert.deepEqual(accepted.acceptance, {
    at: accepted.acceptance.at,
    attempt: saved.tasks[0].attempts[1].id,
    decisions: [],
  })
  assert.equal(f.starts.length, 2)
})

test('feedback matching an approval label stays a request for changes after replay and restart', async (t) => {
  const f = fixture(t)
  await f.assign()
  await f.finish('Initial result')
  const request = { ...accept(f.review()), key: id(), revise: true }
  await f.act('resolve', request)
  assert.equal(f.starts.length, 2)
  assert.match(f.starts[1].input[0].text, /reviewed the result and requested changes.*\n\nAccept result$/)
  assert.doesNotMatch(JSON.stringify(f.starts[1].additionalContext), /verify your revision: Accept result/)
  await f.finish('Updated result')
  const next = f.review()
  await f.act('resolve', accept(next))
  f.restart()
  await f.act('resolve', request)

  const { issues, events } = f.snapshot()
  const sentBack = issues.find((i) => i.id === request.id)
  assert.equal(sentBack.closed, 'Changes requested · Accept result')
  assert.equal(sentBack.acceptance, undefined)
  assert.equal(events.find((e) => e.kind === 'decision' && e.ref === request.id).detail, sentBack.closed)
  assert.deepEqual(
    issues.filter((i) => i.closed === 'Accept result').map((i) => i.id),
    [next.id],
  )
  assert.equal(f.starts.length, 2)
})

test('a missing decision needs explicit confirmation without recording v0 as real evidence', () => {
  const p = { notes: [] }
  const t = { decisionRefs: [pin('legacy', 3)] }
  assert.throws(() => checkReview(p, t), /decision changed/)
  assert.throws(() => reviewReceipt(p, t, [pin('legacy', 3)]), /decision changed/)
  const receipt = reviewReceipt(p, t, [pin('legacy', 0)])
  assert.deepEqual(receipt, {
    at: receipt.at,
    decisions: [{ id: 'legacy', pinnedRevision: 3, reason: 'missing' }],
  })
})

test('rejecting or cancelling a result cannot create a receipt or revive a stale review', async (t) => {
  const f = fixture(t)
  const task = await f.assign()
  await f.finish('Unapproved result')
  const issue = f.review()
  await assert.rejects(f.act('resolve', { id: issue.id, answer: 'Decline' }), /whether to accept/)
  assert.equal(f.review().acceptance, undefined)
  await f.act('cancel', { id: task })
  f.restart()
  await assert.rejects(f.act('resolve', accept(issue)), /already resolved/)
  const saved = f.snapshot()
  assert.equal(saved.tasks[0].status, 'cancelled')
  assert.equal(saved.issues.find((i) => i.id === issue.id).acceptance, undefined)
})

test('legacy acceptances stay unrecorded and an example review never invents a source turn', async (t) => {
  const store = new Store(':memory:')
  t.after(() => store.close())
  const p = makeProject('Examples', '/fixture', 'main')
  p.demo = true
  p.workers = [{ id: 'agent', name: 'Agent', chat: [] }]
  p.tasks = [{ id: 'demo-task', worker: 'agent', title: 'Example', status: 'blocked', deps: [] }]
  p.issues = [
    { id: 'old', kind: 'review', worker: 'agent', task: 'earlier', closed: 'Accept result' },
    {
      id: 'review',
      kind: 'review',
      title: 'Review example',
      worker: 'agent',
      task: 'demo-task',
      result: 'Example output',
    },
  ]
  store.save(p)
  const c = new Coordinator(store, new EventEmitter())
  await c.action({ type: 'resolve', key: id(), project: p.id, ...accept(p.issues[1]) })
  const [legacy, current] = store.load()[0].issues
  assert.equal(legacy.acceptance, undefined)
  assert.deepEqual(current.acceptance, { at: current.acceptance.at, decisions: [] })
})
