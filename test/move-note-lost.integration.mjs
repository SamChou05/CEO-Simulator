// Installed Codex with a disposable home and scripted loopback only.
// Run with node --test test/move-note-lost.integration.mjs
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { input } from '../server/codex.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { withMoveNote } from '../server/move-note.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { isolated, until } from './helpers/codex-loopback.mjs'

test(
  'a lost start receipt on a warm recipient keeps the note on the original submission only',
  { timeout: 20_000 },
  async (t) => {
    const pending = Promise.withResolvers()
    const { c, root, requests } = await isolated(t, (_, n) => (n === 2 ? pending.promise : 'Result ' + n))
    t.after(() => pending.resolve('Stopped'))
    const file = join(root, 'relay.sqlite')
    let db = new Store(file)
    t.after(() => db.close())
    const seed = makeProject('Labels', root, 'main')
    seed.workers = ['Author', 'Check'].map((name) => ({ id: name, name, role: 'Developer', chat: [] }))
    db.save(seed)
    let relay = new Coordinator(db, c)
    const [from, to] = relay.projects[0].workers
    const act = (type, args) => relay.action({ type, project: seed.id, key: id(), ...args })
    const taskById = (key) => relay.projects[0].tasks.find((t) => t.id === key)
    const starts = []
    const finished = new Set()
    const rpc = c.rpc.bind(c)
    let lost
    c.on('event', ({ method, params }) => {
      if (method === 'turn/completed') finished.add(params.turn.id)
    })
    t.mock.method(c, 'rpc', async (method, params) => {
      if (method !== 'turn/start') return rpc(method, params)
      starts.push(params)
      const accepted = await rpc(method, params)
      if (starts.length !== 3) return accepted
      lost = accepted.turn.id
      return new Promise(() => {}) // Only the move's acknowledgment is lost.
    })

    const title = 'Check the export totals.'
    const remaining = 'Check 17 labels per sheet.\nKeep UTF-8 ✓'
    const warm = await act('task', { worker: to.id, title })
    await until(() => taskById(warm).status === 'completed' && !to.run, 'same title on the destination')
    const task = await act('task', { worker: from.id, title })
    await until(() => requests.length === 2 && from.run?.turn, 'source start')
    await act('interrupt', { worker: from.id, expectedTurnId: from.run.turn })
    await until(() => taskById(task).status === 'interrupted' && !from.run, 'source interruption')
    pending.resolve('Stopped')
    const view = relay.snapshot().projects[0]
    const reviewed = view.tasks.find((t) => t.id === task)
    await act('reassign', {
      id: task,
      worker: to.id,
      expectedWorker: from.id,
      expectedStatus: 'interrupted',
      expectedTurnId: null,
      expectedOwner: view.workers.find((w) => w.id === to.id).missionVersion,
      expectedAssignmentVersion: reviewed.assignmentVersion,
      moveNote: { attempt: reviewed.attempts[0].id, remaining },
    })
    await until(() => lost && finished.has(lost), 'Codex completion before Relay receives the start')
    for (const event of ['ready', 'offline', 'event', 'request']) c.removeAllListeners(event)
    const offline = once(c, 'offline')
    c.close()
    await offline
    db.close()
    db = new Store(file)
    await c.connect()
    relay = new Coordinator(db, c)

    const [saved] = db.load()
    const work = saved.tasks.find((t) => t.id === task)
    const [source, run] = work.attempts
    assert.equal(work.status, 'interrupted')
    assert.equal(saved.usage.roots['task:' + task].total, 2)
    assert.equal(work.moveNote, undefined)
    assert.equal(run.turn, undefined)
    assert.equal(run.recovery.thread, to.codex)
    assert.equal(source.recovery.version, reviewed.assignmentVersion)
    assert.deepEqual(
      [run.moveNote.attempt, run.moveNote.worker, run.moveNote.remaining],
      [source.id, to.id, remaining],
    )
    const report = await act('readRecovery', { task, worker: to.id, attempt: run.id })
    assert.match(run.recovery.moveSubmission, /^[a-f0-9]{64}$/)
    assert.equal(report.startMatch, 'completed')
    assert.equal(report.state, 'unknown')
    assert.equal(report.turn, undefined)
    assert.equal(report.reply, undefined)
    assert.deepEqual(report.files ?? [], [])
    assert.deepEqual(db.load()[0], saved)
    assert.equal(requests.length, 3)

    const history = await c.history(to.codex)
    assert.equal(history.length, 2)
    const [prior, latest] = history
    assert.deepEqual(prior.items[0].content, input(title))
    assert.deepEqual([latest.id, latest.status, latest.items[0].clientId], [lost, 'completed', run.id])
    assert.equal(history.flatMap((t) => t.items).filter((i) => i.clientId === run.id).length, 1)
    assert.deepEqual(latest.items[0].content, input(withMoveNote(title, run.moveNote)))
    const [origin] = await c.history(from.codex)
    assert.deepEqual(
      [origin.id, origin.status, origin.items[0].clientId],
      [source.turn, 'interrupted', source.id],
    )

    const resume = {
      key: id(),
      id: task,
      expectedAttemptId: run.id,
      expectedAssignmentVersion: run.recovery.version,
    }
    await act('resume', resume)
    await until(() => taskById(task).status === 'completed', 'explicit Resume')
    await act('resume', resume)
    const [after] = db.load()
    const done = after.tasks.find((t) => t.id === task)
    assert.equal(done.result, 'Result 4')
    assert.deepEqual(
      done.attempts.map((a) => a.moveNote?.remaining),
      [undefined, remaining, undefined],
    )
    assert.equal(after.usage.roots['task:' + task].total, 3)
    assert.deepEqual(
      starts.map((s) => s.threadId),
      [to.codex, from.codex, to.codex, to.codex],
    )
    assert.deepEqual(starts[3].input, input(title))
    assert.equal(requests.length, 4)
    // The previous input prefix still contains the note. Resume adds only the title.
    const previous = requests[2].input
    assert.deepEqual(requests[3].input.slice(0, previous.length), previous)
    const fresh = requests[3].input.slice(previous.length)
    assert.equal(fresh.findLast((x) => x.role === 'user').content.at(-1).text, title)
    const marker = remaining.split('\n')[0]
    assert.equal(JSON.stringify(previous).split(marker).length - 1, 1)
    assert.ok(!JSON.stringify(fresh).includes(marker))
  },
)
