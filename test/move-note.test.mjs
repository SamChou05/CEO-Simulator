import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { CodexPool } from '../server/accounts/pool.mjs'
import { Coordinator } from '../server/coordinator.mjs'
import { moveEvidenceOptions } from '../server/move-evidence.mjs'
import { formatMoveNote } from '../server/move-note.mjs'
import { requestDigest } from '../server/request-digest.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { temporaryRepository } from './temporary-repository.mjs'

const title = 'Publish the API guide'
const draft = 'Private draft from the original conversation'
const note = {
  completed: 'Updated the request example.',
  remaining: 'Document the response headers.',
  caution: 'Keep the compatibility table intact.',
}

function provider(account, online, starts, loseReply) {
  return Object.assign(new EventEmitter(), {
    online,
    signedIn: online,
    async rpc(method, params) {
      if (method === 'turn/start') starts.push({ account, ...params })
      if (method === loseReply) throw new Error('Connection lost')
      if (method === 'thread/start' || method === 'thread/resume')
        return { thread: { id: params.threadId ?? id(), status: { type: 'idle' } } }
      if (method === 'thread/name/set') return {}
      assert.equal(method, 'turn/start')
      return { turn: { id: id() } }
    },
  })
}

async function fixture(t, status) {
  let db
  t.after(() => db?.close())
  const cwd = temporaryRepository(t)
  const starts = []
  async function restart(online = true, loseReply) {
    const first = !db
    db?.close()
    db = new Store(join(cwd, '.git', 'relay.sqlite'))
    if (first) {
      const seed = makeProject('Guide', cwd, 'main')
      seed.workers = [
        { id: 'A', name: 'Ada', instructions: 'Private instructions for Ada', chat: [] },
        { id: 'B', name: 'Ben', accountId: 'work', chat: [] },
        { id: 'C', name: 'Cam', chat: [] },
      ]
      db.save(seed)
    }
    const client = new CodexPool([
      { id: 'default', name: 'Default', client: provider('default', true, starts) },
      { id: 'work', name: 'Work', client: provider('work', online, starts, loseReply) },
    ])
    const c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', dirty: false }),
    })
    const [p] = c.projects
    const act = async (type, fields) => {
      const result = await c.action({ key: id(), project: p.id, type, ...fields })
      await flush()
      return result
    }
    const finish = async (status) => {
      const w = p.workers.find((worker) => worker.run)
      await c.finish(p, w, { id: w.run.turn, status })
      await flush()
    }
    client.emit('ready', 'default')
    await flush()
    if (first) {
      await act('task', { worker: 'A', title, context: 'Use version two.' })
      const [w] = p.workers
      c.onEvent({
        method: 'item/completed',
        params: {
          threadId: w.codex,
          turnId: w.run.turn,
          item: { id: id(), type: 'agentMessage', phase: 'final_answer', text: draft },
        },
      })
      await finish(status)
      assert.ok(w.chat.some((row) => row.text === draft))
    }
    const [task] = p.tasks
    const move = (worker) => {
      const [project] = c.snapshot().projects
      return {
        key: id(),
        id: task.id,
        worker,
        expectedOwner: project.workers.find((w) => w.id === worker).missionVersion,
        expectedWorker: task.worker,
        expectedAssignmentVersion: project.tasks[0].assignmentVersion,
        expectedTurnId: null,
        expectedStatus: task.status,
      }
    }
    const reviewed = () => ({ ...move('B'), moveNote: { attempt: task.attempts.at(-1).id, ...note } })
    return { act, finish, move, reviewed, restart, starts, task, workers: p.workers, project: p }
  }
  return restart(false)
}

test('a reviewed continuation note reaches only its selected account once across restarts and retries', async (t) => {
  let f = await fixture(t, 'failed')
  const request = f.reviewed()
  await f.act('reassign', request)
  f = await f.restart(false)
  assert.equal(await f.act('reassign', request), request.id)
  await assert.rejects(
    f.act('reassign', {
      ...request,
      moveNote: { ...request.moveNote, caution: 'Different guidance' },
    }),
    /different action/i,
  )
  assert.equal(f.task.status, 'queued')
  assert.equal(f.starts.length, 1)

  f = await f.restart()
  await f.act('reassign', request)
  assert.deepEqual(
    f.starts.map((turn) => turn.account),
    ['default', 'work'],
  )
  const turn = f.starts[1]
  const text = turn.input.map((item) => item.text).join('\n')
  assert.ok(text.includes(title))
  assert.ok(text.includes(formatMoveNote(request.moveNote)))
  assert.match(JSON.stringify(turn.additionalContext), /Use version two\./)
  assert.doesNotMatch(JSON.stringify(turn), /Private draft|Private instructions/)
  for (const line of Object.values(note)) assert.equal(JSON.stringify(turn).split(line).length, 2)
  assert.equal(f.workers[1].chat.filter((row) => row.role === 'user').at(-1).text, text)
  await f.finish('interrupted')
  f = await f.restart()
  await f.act('resume', { id: request.id })
  assert.deepEqual(
    f.starts.map((turn) => turn.account),
    ['default', 'work', 'work'],
  )
  for (const line of Object.values(note)) assert.equal(JSON.stringify(f.starts[2]).includes(line), false)
})

test('a fresh attempt invalidates a continuation note even with the same owner, status and assignment', async (t) => {
  const f = await fixture(t, 'interrupted')
  const previous = f.reviewed()
  await f.act('resume', { id: previous.id })
  await f.finish('interrupted')
  const current = f.reviewed()
  assert.notEqual(current.moveNote.attempt, previous.moveNote.attempt)
  await assert.rejects(f.act('reassign', { ...current, moveNote: previous.moveNote }), /continuation note/i)
  assert.equal(f.task.worker, 'A')
  assert.equal(f.task.status, 'interrupted')
  assert.equal(f.starts.length, 2)
  await f.act('reassign', current)
  assert.equal(f.task.worker, 'B')
})

for (const lost of ['thread/start', 'turn/start']) {
  test(
    'a lost ' + lost + ' response preserves exactly one note submission across manual resume',
    async (t) => {
      let f = await fixture(t, 'failed')
      const request = f.reviewed()
      await f.act('reassign', request)
      f = await f.restart(true, lost)
      assert.equal(f.task.status, 'failed')
      f = await f.restart()
      const submitted = lost === 'turn/start' ? 2 : 1
      assert.equal(f.starts.length, submitted)
      await f.act('resume', { id: request.id })
      assert.equal(f.starts.length, submitted + 1)
      assert.ok(f.starts[1].input[0].text.includes(formatMoveNote(request.moveNote)))
      assert.match(JSON.stringify(f.starts[1].additionalContext), /Another worker’s previous attempt failed/)
      for (const line of Object.values(note)) assert.equal(JSON.stringify(f.starts).split(line).length, 2)
    },
  )
}

test('a legacy receipt for a server that ignored note fields cannot confirm their submission', async (t) => {
  const f = await fixture(t, 'interrupted')
  const request = f.reviewed()
  f.project.calls['action:' + request.key] = {
    result: request.id,
    actionRequest: requestDigest({ type: 'reassign', project: f.project.id, ...request }),
  }
  await assert.rejects(f.act('reassign', request), /different action/i)
  assert.equal(f.task.worker, 'A')
  assert.equal(f.task.moveNote, undefined)
})

test('cancelling a queued reassignment removes the pending note without sending it', async (t) => {
  let f = await fixture(t, 'interrupted')
  await f.act('reassign', f.reviewed())
  assert.ok(f.task.moveNote)
  await f.act('cancel', { id: f.task.id })
  f = await f.restart()
  assert.equal(f.task.status, 'cancelled')
  assert.equal(f.task.moveNote, undefined)
  assert.equal(f.starts.length, 1)
})

test('notes require the complete source and destination review and only explicit text fields', async (t) => {
  const f = await fixture(t, 'failed')
  const request = f.reviewed()
  const before = structuredClone(f.task)
  for (const [key, stale] of Object.entries({
    expectedOwner: '0'.repeat(64),
    expectedAssignmentVersion: '0'.repeat(32),
    expectedStatus: 'interrupted',
    expectedWorker: 'C',
    expectedTurnId: 'previous-turn',
  })) {
    const missing = { ...request }
    delete missing[key]
    await assert.rejects(f.act('reassign', missing), 'missing ' + key)
    await assert.rejects(f.act('reassign', { ...request, [key]: stale }), 'changed ' + key)
  }
  const { attempt } = request.moveNote
  for (const moveNote of [
    { attempt, completed: '   ' },
    { attempt, completed: 1 },
    { attempt, remaining: 'x'.repeat(2001) },
    { attempt, caution: 'invalid\0text' },
    { ...request.moveNote, transcript: draft },
  ]) {
    await assert.rejects(f.act('reassign', { ...request, moveNote }), /continuation note/i)
  }
  assert.deepEqual(f.task, before)
  assert.equal(f.starts.length, 1)
  await f.act('reassign', { ...request, moveNote: { attempt, remaining: note.remaining } })
  assert.equal(f.task.worker, 'B')
})

for (const type of ['reassign', 'editTask']) {
  test(type + ' retires a pending note when the destination changes', async (t) => {
    let f = await fixture(t, 'interrupted')
    await f.act('reassign', f.reviewed())
    await f.act('pause', { paused: true })
    await f.act(type, { ...f.move('C'), ...(type === 'editTask' && { title }) })
    f = await f.restart()
    await f.act('pause', { paused: false })
    assert.equal(f.workers[2].run.task, f.task.id)
    assert.deepEqual(
      f.starts.map((turn) => turn.account),
      ['default', 'default'],
    )
    for (const line of Object.values(note)) assert.equal(JSON.stringify(f.starts[1]).includes(line), false)
  })
}

test('only selected historical observations reach the receiving turn, once, without logs or private text', async (t) => {
  let f = await fixture(t, 'failed')
  const prior = f.task.attempts.at(-1)
  prior.before = { branch: 'main', dirty: false, revision: 'a'.repeat(40) }
  prior.after = { branch: 'private-branch', dirty: true, revision: 'b'.repeat(40) }
  const check = {
    id: 'check',
    worker: 'A',
    cwd: prior.cwd,
    branch: 'main',
    source: 'package.json',
    name: 'lint',
    revision: 'c'.repeat(40),
    startedAt: 1,
    endedAt: 2,
    status: 'failed',
    code: 1,
    reason: 'Private diagnostic',
    stdout: { text: 'Private output' },
  }
  f.task.checkRuns = [check]
  const evidence = moveEvidenceOptions(f.task).filter((row) => row.kind !== 'before')
  assert.deepEqual(
    evidence.map((row) => row.kind),
    ['after', 'check'],
  )
  const request = { ...f.move('B'), moveNote: { attempt: prior.id, evidence } }
  check.worker = 'C'
  await assert.rejects(f.act('reassign', request), /evidence/i)
  assert.equal(f.task.worker, 'A')
  check.worker = 'A'
  await f.act('reassign', { ...request, key: id() })
  const sealed = evidence.map(({ kind, id, summary }) => ({ kind, id, summary }))
  assert.deepEqual(f.task.moveNote.evidence, sealed)
  f = await f.restart()
  assert.equal(f.starts.length, 2)
  const turn = f.starts[1]
  assert.equal(turn.account, 'work')
  assert.ok(turn.input[0].text.includes(formatMoveNote(request.moveNote)))
  assert.deepEqual(f.task.attempts.at(-1).moveNote.evidence, sealed)
  const body = JSON.stringify(turn)
  for (const row of evidence) assert.equal(body.split(row.summary).length, 2)
  assert.doesNotMatch(
    body,
    /a{40}|Private draft|Private instructions|Private diagnostic|Private output|private-branch/,
  )
  await f.finish('interrupted')
  f = await f.restart()
  await f.act('resume', { id: request.id })
  assert.equal(f.starts.length, 3)
  assert.doesNotMatch(JSON.stringify(f.starts[2]), /Selected history|b{40}|c{40}/)
})
