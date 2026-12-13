import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { Coordinator } from '../server/coordinator.mjs'
import { id, makeProject, Store } from '../server/store.mjs'
import { groupText } from './helpers/context-groups.mjs'

async function moved(t, requireCode = false) {
  const cwd = mkdtempSync(join(tmpdir(), 'relay-pending-'))
  let db, c, p
  t.after(() => {
    db?.close()
    rmSync(cwd, { recursive: true, force: true })
  })
  const seed = makeProject('Guide', cwd, 'main')
  seed.workers = ['A', 'B', 'C'].map((name) => ({ id: name, name, codex: name, chat: [] }))
  seed.tasks = ['shared', 'private'].map((id) => ({
    id,
    worker: 'C',
    title: id,
    status: 'completed',
    deps: [],
    result: 'RESULT_' + id,
  }))
  const starts = []
  function boot() {
    db?.close()
    db = new Store(join(cwd, 'test.sqlite'))
    if (!c) db.save(seed)
    const client = Object.assign(new EventEmitter(), {
      online: true,
      signedIn: true,
      async rpc(method, params) {
        assert.equal(method, 'turn/start')
        starts.push(params)
        return { turn: { id: id() } }
      },
    })
    c = new Coordinator(db, client, undefined, {
      observeCheckout: () => ({ branch: 'main', revision: 'a'.repeat(40), dirty: false }),
    })
    c.bind = async () => {}
    p = c.projects[0]
    client.emit('ready')
  }
  boot()
  async function act(type, fields) {
    const result = await c.action({ type, key: id(), project: p.id, ...fields })
    await flush()
    return result
  }
  async function finish(worker, status, text) {
    const w = p.workers.find((w) => w.id === worker)
    const turnId = w.run.turn
    if (text)
      c.onEvent({
        method: 'item/completed',
        params: {
          threadId: w.codex,
          turnId,
          item: { id: id(), type: 'agentMessage', phase: 'final_answer', text },
        },
      })
    await c.finish(p, w, { id: turnId, status })
    await flush()
  }

  const original = { worker: 'A', title: 'Review schema', context: 'Keep v2 compatible.' }
  const review = await act('task', original)
  const task = () => p.tasks.find((row) => row.id === review)
  await finish('A', 'failed')
  await act('pause', { paused: true })
  const future = await act('task', { worker: 'C', title: 'Prepare schema' })
  const deps = [future, 'shared', 'private']
  await act('editTask', { ...original, id: review, deps, codeDeps: requireCode ? [future] : [] })
  const [view] = c.snapshot().projects
  const request = {
    key: id(),
    id: review,
    worker: 'B',
    expectedWorker: 'A',
    expectedStatus: 'failed',
    expectedTurnId: null,
    expectedOwner: view.workers[1].missionVersion,
    expectedAssignmentVersion: view.tasks.find((row) => row.id === review).assignmentVersion,
    moveNote: {
      attempt: task().attempts[0].id,
      omitResults: ['private'],
      omitPendingResults: [future],
      remaining: 'Check the index.',
    },
  }
  await act('reassign', request)
  boot()
  const choice = structuredClone(task().moveNote)
  assert.deepEqual(choice.omitResults, [future, 'private'])
  assert.ok(!Object.hasOwn(choice, 'omitPendingResults'))
  assert.deepEqual(task().deps, deps)
  assert.equal(await act('reassign', request), review)
  const { omitPendingResults, ...withoutFuture } = request.moveNote
  await assert.rejects(act('reassign', { ...request, moveNote: withoutFuture }), /different action/)
  await assert.rejects(act('reassign', { ...request, key: id() }), /original attempt or destination changed/)
  assert.deepEqual(task().moveNote, choice)
  assert.equal(starts.length, 1)
  await act('pause', { paused: false })
  const threads = () => starts.map((row) => row.threadId)
  assert.deepEqual(threads(), ['A', 'C'])
  assert.equal(task().status, 'waiting')
  await finish('C', 'completed', 'RESULT_future')
  return { task, choice, request, starts, threads, act, finish, deps, future }
}

const results = (turn) =>
  JSON.parse(groupText(turn.additionalContext, 'relayResults')).map((row) => [row.id, row.text])

test('a future prerequisite gates the move but its result stays out of exactly one submission', async (t) => {
  const { task, choice, request, starts, threads, act, finish, deps } = await moved(t)
  assert.deepEqual(threads(), ['A', 'C', 'B'])
  const first = starts[2]
  assert.match(first.input[0].text, /Check the index\./)
  assert.match(first.input[0].text, /2 prerequisite results omitted for this attempt only/)
  assert.match(groupText(first.additionalContext), /Keep v2 compatible/)
  assert.doesNotMatch(JSON.stringify(first), /RESULT_future|RESULT_private|omitPendingResults/)
  assert.deepEqual(results(first), [['R2', 'RESULT_shared']])
  const sources = JSON.parse(
    groupText(first.additionalContext).split('Prerequisite sources: ')[1].split('\n')[0],
  )
  assert.deepEqual(
    sources.map((row) => [row.id, row.task]),
    deps.map((dep, i) => ['R' + (i + 1), dep]),
  )
  assert.equal(task().moveNote, undefined)
  assert.deepEqual(task().attempts.at(-1).moveNote, choice)
  await finish('B', 'interrupted')
  assert.equal(await act('reassign', request), task().id)
  assert.equal(task().moveNote, undefined)
  await act('resume', { id: task().id })
  assert.deepEqual(threads(), ['A', 'C', 'B', 'B'])
  assert.deepEqual(results(starts[3]), [
    ['R1', 'RESULT_future'],
    ['R2', 'RESULT_shared'],
    ['R3', 'RESULT_private'],
  ])
  assert.equal(starts[3].input[0].text, 'Review schema')
})

test('omitting a pending code result cannot bypass missing commit proof', async (t) => {
  const { task, choice, threads, future } = await moved(t, true)
  assert.deepEqual(threads(), ['A', 'C'])
  assert.equal(task().status, 'waiting')
  assert.match(task().waitReason, /did not record a new commit/)
  assert.deepEqual(task().codeDeps, [future])
  assert.deepEqual(task().moveNote, choice)
})
