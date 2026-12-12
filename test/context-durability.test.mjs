import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'

const item = { id: 'reply', role: 'agent', text: 'Source text', at: 8 }
const source = {
  worker: 'A',
  source: item.id,
  sourceRole: item.role,
  sourceAt: item.at,
  sourceDigest: createHash('sha256').update(JSON.stringify(item.text)).digest('hex'),
}
const brief = (expectedRevision, goals) => ({
  type: 'brief',
  key: id(),
  expectedRevision,
  goals,
  constraints: 'Stay offline',
  conventions: 'Use TypeScript',
})
const task = (worker = 'A', decisionRefs) => ({ type: 'task', worker, title: 'Check behavior', decisionRefs })

function fixture(t) {
  const db = new Store(':memory:')
  t.after(() => db.close())
  const seed = makeProject('Context', '/fixture', 'main')
  seed.workers = ['A', 'B'].map((name) => ({ id: name, name, codex: name, chat: name === 'A' ? [item] : [] }))
  db.save(seed)
  const starts = []
  const atBind = []
  let c, p, barrier
  let writes = 0
  const save = db.save.bind(db)
  db.save = (...args) => {
    writes++
    return save(...args)
  }
  const restart = () => {
    const client = Object.assign(new EventEmitter(), { online: true, signedIn: true })
    client.rpc = async (method, args) => {
      if (method !== 'turn/start') return {}
      starts.push(JSON.stringify(args.additionalContext))
      return { turn: { id: id() } }
    }
    c = new Coordinator(db, client, undefined, {
      observeCheckout: () => barrier?.promise ?? { dirty: false },
    })
    c.bind = async () => {
      atBind.push(db.load()[0])
    }
    p = c.projects[0]
    client.emit('ready')
  }
  restart()
  async function act(a) {
    const result = await c.action({ project: p.id, key: id(), ...a })
    await flush()
    return result
  }
  return {
    db,
    act,
    restart,
    starts,
    atBind,
    get p() {
      return p
    },
    issues: () => c.snapshot().projects[0].issues,
    team: () => c.agent(p, p.workers[0], 'relay_team', {}),
    hold() {
      barrier = Promise.withResolvers()
      return async () => {
        barrier.resolve({ dirty: false })
        barrier = undefined
        await flush()
      }
    },
    async reject(a, at = 'history') {
      const target =
        at === 'history'
          ? 'history'
          : `projects WHEN json_type(NEW.data,'$.calls."action:${a.key}"') IS NOT NULL`
      db.db.exec(`CREATE TEMP TRIGGER reject_edit BEFORE INSERT ON ${target}
        BEGIN SELECT RAISE(ABORT, 'edit rejected'); END`)
      await assert.rejects(act(a), /edit rejected/)
      db.db.exec('DROP TRIGGER reject_edit')
    },
    async retry(a, expected) {
      const prior = writes
      assert.deepEqual(await Promise.all([act(a), act(a)]), [expected, expected])
      assert.equal(writes, prior + 1)
      assert.ok(db.load()[0].calls['action:' + a.key])
    },
    async finish(status = 'completed') {
      const [w] = p.workers
      await c.finish(p, w, { id: w.run.turn, status })
      await flush()
    },
  }
}

test('an aborted brief edit during dispatch keeps the prior prompt, revision and history', async (t) => {
  const f = fixture(t)
  await f.act(brief(1, 'Approved goals'))
  const release = f.hold()
  await f.act(task())
  const edit = brief(2, 'Rejected goals')
  await f.reject(edit)
  await release()
  assert.equal(f.starts.length, 1)
  assert.match(f.starts[0], /Approved goals/)
  assert.doesNotMatch(f.starts[0], /Rejected goals/)
  const receipt = f.p.tasks[0].attempts[0].brief
  assert.equal(receipt.revision, 2)
  assert.equal(f.p.briefHistory.length, 1)
  assert.equal(f.p.events.filter((e) => e.kind === 'note').length, 1)
  await f.retry(edit)
  assert.equal(receipt.revision, 2)
  assert.deepEqual(
    f.p.briefHistory.map((b) => [b.revision, b.brief.goals]),
    [
      [1, ''],
      [2, 'Approved goals'],
    ],
  )
  await assert.rejects(f.act(brief(2, 'Stale edit')), /brief changed/)
  await f.finish()
  f.restart()
  await f.act(edit)
  assert.equal(f.p.briefRevision, 3)
  assert.equal(f.db.history(f.p).filter((e) => e.kind === 'note').length, 2)
})

test('a new decision rejected on its receipt is invisible to later turns and team reads', async (t) => {
  const f = fixture(t)
  const create = { type: 'note', key: id(), text: 'Rejected policy', decision: true }
  await f.reject(create, 'receipt')
  await f.act(task())
  assert.doesNotMatch(f.starts[0], /Rejected policy/)
  assert.deepEqual(f.team().brief.decisions, [])
  assert.deepEqual(f.p.tasks[0].attempts[0].brief.decisions, [])
  assert.equal(f.db.history(f.p).filter((e) => e.kind === 'note').length, 0)
  await f.retry(create, create.key)
  assert.deepEqual(f.team().brief.decisions, [create.text])
  assert.deepEqual(f.p.tasks[0].attempts[0].brief.decisions, [])
})

for (const [type, operation] of [
  ['note', 'edit'],
  ['deleteNote', 'withdrawal'],
]) {
  test(
    'decision ' + operation + ' affects pins only after success and preserves source history',
    async (t) => {
      const f = fixture(t)
      const key = await f.act({ type: 'note', decision: true, ...source, text: 'Original policy' })
      await f.act({ type: 'note', id: key, expectedRevision: 1, text: 'Current policy' })
      const [note] = f.p.notes
      const refs = [{ id: key, revision: 2 }]
      await f.act({ type: 'pauseWorker', worker: 'B', paused: true, expectedRevision: 0 })
      await f.act(task('B', refs))
      const release = f.hold()
      await f.act(task('A', refs))
      const edit = { type, key: id(), id: key, expectedRevision: 2, source: 'other', text: 'Changed policy' }
      await f.reject(edit)
      await release()
      assert.equal(f.starts.length, 1)
      assert.match(f.starts[0], /Current policy/)
      assert.equal(f.p.tasks[0].status, 'queued')
      assert.deepEqual(f.issues(), [])
      assert.equal(note.history.length, 1)
      assert.equal(note.revision, 2)
      assert.equal(note.withdrawn, undefined)
      await f.retry(edit, key)
      assert.equal(f.p.notes[0], note)
      assert.equal(note.source, item.id)
      assert.equal(note.sourceDigest, source.sourceDigest)
      assert.equal(note.revision, 3)
      assert.equal(!!note.withdrawn, type === 'deleteNote')
      assert.deepEqual(
        note.history.map((h) => [h.revision, h.text]),
        [
          [1, 'Original policy'],
          [2, 'Current policy'],
        ],
      )
      assert.equal(f.p.tasks[0].status, 'waiting')
      assert.deepEqual(f.p.tasks[0].decisionRefs, refs)
      assert.deepEqual(f.p.tasks[1].attempts[0].brief.decisions, refs)
      assert.equal(f.issues().filter((i) => i.kind === 'decision change').length, 2)
      assert.match(f.db.history(f.p)[0].detail, /2 assignments/)
      await assert.rejects(f.act({ ...edit, key: id() }), /decision changed|withdrawn/)
      assert.equal(f.starts.length, 1)
    },
  )
}

for (const change of ['save', 'edit', 'remove']) {
  test(
    'a rejected finding ' + change + ' leaves the live team view and source bookmark intact',
    async (t) => {
      const f = fixture(t)
      await f.act(task())
      const original = { type: 'note', key: id(), ...source, text: 'Saved summary' }
      if (change !== 'save') await f.act(original)
      const edit =
        change === 'save'
          ? original
          : {
              type: change === 'edit' ? 'note' : 'deleteNote',
              id: original.key,
              key: id(),
              expectedRevision: 1,
              text: 'Updated summary',
            }
      const team = f.team()
      const prior = structuredClone(f.p)
      const dbBefore = f.db.load()
      const history = f.db.history(f.p)
      await f.reject(edit)
      assert.deepEqual(f.team(), team)
      assert.deepEqual(f.p, prior)
      assert.deepEqual(f.db.load(), dbBefore)
      assert.deepEqual(f.db.history(f.p), history)
      await f.retry(edit, original.key)
      const expected = structuredClone(f.p.notes)
      await f.finish()
      f.restart()
      assert.equal(await f.act(edit), original.key)
      assert.deepEqual(f.p.notes, expected)
      if (change === 'remove') assert.equal(f.p.notes.length, 0)
      else {
        assert.equal(f.p.notes[0].sourceDigest, source.sourceDigest)
        assert.equal(f.p.notes[0].text, edit.text)
        await assert.rejects(f.act({ ...original, key: id() }), /already saved/)
      }
    },
  )
}

test('failed no-op writes cannot leave a cached success or create history', async (t) => {
  const f = fixture(t)
  const note = await f.act({ type: 'note', text: 'Prior' })
  await f.act(brief(1, 'Current'))
  const history = f.db.history(f.p)
  for (const a of [
    brief(2, 'Current'),
    { type: 'note', key: id(), id: note, expectedRevision: 1, text: ' Prior ' },
  ]) {
    await f.reject(a, 'receipt')
    assert.equal(f.p.calls['action:' + a.key], undefined)
    await f.retry(a, a.id)
  }
  assert.deepEqual(f.db.history(f.p), history)
})

// Revising a pin can make a different assignment the first ready item on
// the same worker. No reservation, even for that task, precedes consent.
test('a decision cannot release the next task ahead of a budget hold until its receipt commits', async (t) => {
  const f = fixture(t)
  await f.act({ type: 'usageLimits', turns: 1, concurrent: 1, peer: 0 })
  const decision = await f.act({ type: 'note', decision: true, text: 'Version one' })
  const first = await f.act(task('A', [{ id: decision, revision: 1 }]))
  await f.finish('failed')
  await f.act({ type: 'resume', id: first })
  const next = await f.act(task())
  const edit = { type: 'note', key: id(), id: decision, expectedRevision: 1, text: 'Version two' }
  const held = () => f.issues().some((i) => i.kind === 'budget' && !i.closed)
  assert.ok(held())
  await f.reject(edit, 'receipt')
  assert.equal(f.atBind.length, 1)
  assert.ok(held())
  assert.equal(f.p.tasks[0].status, 'queued')
  assert.equal(f.p.usage.roots['task:' + next], undefined)
  await f.act(edit)
  await f.act(edit)
  assert.equal(f.atBind.length, 2)
  const saved = f.atBind[1]
  assert.equal(saved.calls['action:' + edit.key].result, decision)
  assert.equal(saved.notes[0].revision, 2)
  assert.equal(saved.tasks[0].status, 'waiting')
  assert.equal(saved.workers[0].run.task, next)
  assert.equal(f.p.usage.roots['task:' + next].turns, 1)
  assert.match(f.starts[1], /Version two/)
})
